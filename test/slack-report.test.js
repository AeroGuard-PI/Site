const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const slack = require('../src/services/slackReportService');
const auth = require('../src/middlewares/autorizacao');
const machines = require('../src/models/maquinaModel');
const users = require('../src/models/usuarioModel');
const monitor = require('../src/models/monitoramentoModel');
const companies = require('../src/models/empresaModel');
const pdf = require('../src/services/reportPdfService');

process.env.SESSION_SECRET = 'teste-seguro';
const token = 'xoxb-token-ficticio';
const canal = 'C00000002';
const outroCanal = 'C00000003';
const fileId = 'F123ABC456';
const uploadUrl = 'https://files.slack.com/upload/v1/URL-FICTICIA';
const destinos = new Map([[2, canal], [3, outroCanal]]);
const args = { empresaId: 2, canal, pdf: Buffer.from('%PDF-ficticio'), filename: 'relatorio-cpu.pdf', title: 'Relatório de CPU — AeroGuard' };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });
const ticket = () => json({ ok: true, upload_url: uploadUrl, file_id: fileId });
const completo = () => json({ ok: true, files: [{ id: fileId }] });
const sucesso = [ticket, () => new Response('OK'), completo];

function configurar(t, values = {}) {
    const consulta = t.mock.method(companies, 'buscarCanalRelatorios', async empresaId => {
        const destino = destinos.get(Number(empresaId));
        return destino ? [{ canal_relatorios: destino }] : [];
    });
    const vars = { SLACK_BOT_TOKEN: token, ...values };
    const old = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
    for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : process.env[k] = v;
    t.after(() => { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : process.env[k] = v; });
    return consulta;
}
function mock(steps = sucesso) {
    const calls = [];
    return { calls, fetchImpl: async (url, options) => {
        const n = calls.length;
        calls.push({ url, ...options });
        assert.ok(steps[n], 'chamada HTTP inesperada');
        return steps[n](url, options);
    } };
}

test('Slack resolve o canal de PDFs no banco por empresa, sem usar o mapa no ambiente', async t => {
    const consulta = configurar(t, { SLACK_CHANNELS_JSON: JSON.stringify({ 2: { channelId: outroCanal } }) });
    assert.equal(await slack.resolverDestino(2), canal);
    assert.equal(await slack.resolverDestino(3), outroCanal);
    await assert.rejects(slack.resolverDestino(9), { code: 'SLACK_CHANNEL_DENIED' });
    assert.deepEqual(consulta.mock.calls.map(call => call.arguments), [[2], [3], [9]]);
    const m = mock();
    await assert.rejects(slack.enviar({ ...args, canal: outroCanal }, m), { code: 'SLACK_CHANNEL_DENIED' });
    assert.equal(m.calls.length, 0);
});

test('Slack não usa o canal de alertas quando o canal de PDFs está ausente', async t => {
    const consulta = configurar(t);
    for (const value of [null, '']) {
        consulta.mock.mockImplementation(async () => [{ ativo: 1, canal: outroCanal, canal_relatorios: value }]);
        await assert.rejects(slack.resolverDestino(2), { code: 'SLACK_CHANNEL_DENIED' });
    }
    consulta.mock.mockImplementation(async () => [{ ativo: 0, canal: outroCanal, canal_relatorios: canal }]);
    assert.equal(await slack.resolverDestino(2), canal);
});

test('Slack recusa destino inválido, consulta indisponível ou token ausente', async t => {
    const consulta = configurar(t);
    for (const value of ['#relatorios', 'https://example.com', 123]) {
        consulta.mock.mockImplementation(async () => [{ canal_relatorios: value }]);
        await assert.rejects(slack.resolverDestino(2), { code: 'SLACK_NOT_CONFIGURED' });
    }
    consulta.mock.mockImplementation(async () => { throw new Error('Detalhes privados do banco'); });
    await assert.rejects(slack.resolverDestino(2), { code: 'SLACK_NOT_CONFIGURED' });
    for (const id of [0, -1, '2 OR 1=1']) {
        await assert.rejects(slack.resolverDestino(id), { code: 'SLACK_CHANNEL_DENIED' });
    }
    const antes = consulta.mock.callCount();
    delete process.env.SLACK_BOT_TOKEN;
    await assert.rejects(slack.resolverDestino(2), { code: 'SLACK_NOT_CONFIGURED' });
    assert.equal(consulta.mock.callCount(), antes);
});

test('Slack upload completo usa bytes originais, autorização apenas nas APIs e destino privado', async t => {
    configurar(t);
    const m = mock();
    assert.deepEqual(await slack.enviar(args, m), { ok: true });
    assert.deepEqual(m.calls.map(c => c.url), ['https://slack.com/api/files.getUploadURLExternal', uploadUrl, 'https://slack.com/api/files.completeUploadExternal']);
    assert.equal(m.calls[0].body.get('length'), String(args.pdf.length));
    assert.equal(m.calls[0].body.get('filename'), args.filename);
    assert.equal(m.calls[0].headers.Authorization, `Bearer ${token}`);
    assert.equal(m.calls[1].headers.Authorization, undefined);
    assert.equal(m.calls[1].body, args.pdf);
    assert.equal(m.calls[2].headers.Authorization, `Bearer ${token}`);
    assert.deepEqual(JSON.parse(m.calls[2].body), { files: [{ id: fileId, title: args.title }], channel_id: canal });
    assert.ok(m.calls.every(c => c.redirect === 'error' && c.signal instanceof AbortSignal));
});

for (const [nome, steps, code, count] of [
    ['ticket HTTP falhou', [() => json({}, 503)], 'SLACK_HTTP_ERROR', 1],
    ['ticket API recusado com HTTP 200', [() => json({ ok: false, error: 'unknown_error' })], 'SLACK_API_ERROR', 1],
    ['token inválido', [() => json({ ok: false, error: 'invalid_auth' })], 'SLACK_CREDENTIALS', 1],
    ['escopo ausente', [() => json({ ok: false, error: 'missing_scope' })], 'SLACK_CREDENTIALS', 1],
    ['transferência falhou', [ticket, () => new Response('erro', { status: 500 })], 'SLACK_HTTP_ERROR', 2],
    ['finalização HTTP falhou', [ticket, sucesso[1], () => json({}, 503)], 'SLACK_DELIVERY_UNKNOWN', 3],
    ['finalização API recusada', [ticket, sucesso[1], () => json({ ok: false, error: 'not_in_channel' })], 'SLACK_CHANNEL_UNAVAILABLE', 3],
    ['finalização com erro de resultado incerto', [ticket, sucesso[1], () => json({ ok: false, error: 'internal_error' })], 'SLACK_DELIVERY_UNKNOWN', 3],
    ['finalização sem confirmação do arquivo', [ticket, sucesso[1], () => json({ ok: true, files: [] })], 'SLACK_DELIVERY_UNKNOWN', 3],
    ['resposta malformada', [() => new Response('html')], 'SLACK_NETWORK_ERROR', 1],
    ['falha de rede durante finalização', [ticket, sucesso[1], () => { throw new Error('URL-FICTICIA'); }], 'SLACK_DELIVERY_UNKNOWN', 3]
]) {
    test(`Slack: ${nome}, sem retry e com desbloqueio`, async t => {
        configurar(t);
        const m = mock(steps);
        await assert.rejects(slack.enviar(args, m), { code });
        assert.equal(m.calls.length, count);
        assert.deepEqual(await slack.enviar(args, mock()), { ok: true });
    });
}

test('Slack limita requisições conforme Retry-After, sem retry automático', async t => {
    configurar(t);
    for (const step of [() => json({}, 429, { 'Retry-After': '23' }), () => json({ ok: false, error: 'ratelimited' }, 200, { 'Retry-After': '23' })]) {
        const m = mock([step]);
        await assert.rejects(slack.enviar(args, m), { code: 'SLACK_RATE_LIMIT', status: 429, retryAfter: 23 });
        assert.equal(m.calls.length, 1);
    }
});

test('Slack rejeita URL não autorizada antes de enviar o PDF', async t => {
    configurar(t);
    for (const url of ['http://files.slack.com/upload/v1/x', 'https://files.slack.com.evil.test/upload/v1/x', 'https://files.slack.com:8443/upload/v1/x', 'https://user:pass@files.slack.com/upload/v1/x', 'https://files.slack.com/other', 'https://evil.test/upload/v1/x']) {
        const m = mock([() => json({ ok: true, upload_url: url, file_id: fileId })]);
        await assert.rejects(slack.enviar(args, m), { code: 'SLACK_INVALID_UPLOAD' });
        assert.equal(m.calls.length, 1);
    }
    const m = mock([() => json({ ok: true, upload_url: uploadUrl, file_id: '' })]);
    await assert.rejects(slack.enviar(args, m), { code: 'SLACK_INVALID_UPLOAD' });
    assert.equal(m.calls.length, 1);
});

const aguardarAbort = (_, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('abort')), { once: true }));
for (const [etapa, steps, code] of [
    ['ticket', [aguardarAbort], 'SLACK_TIMEOUT'],
    ['transferência', [ticket, aguardarAbort], 'SLACK_TIMEOUT'],
    ['finalização', [ticket, sucesso[1], aguardarAbort], 'SLACK_DELIVERY_UNKNOWN']
]) {
    test(`Slack timeout na ${etapa} e liberação do bloqueio`, async t => {
        configurar(t);
        const m = mock(steps);
        await assert.rejects(slack.enviar(args, { ...m, timeoutMs: 15 }), { code });
        assert.equal(m.calls.length, steps.length);
        assert.deepEqual(await slack.enviar(args, mock()), { ok: true });
    });
}

test('Slack timeout inclui leitura da resposta JSON', async t => {
    configurar(t);
    const m = mock([(_, { signal }) => ({ ok: true, status: 200, json: () => aguardarAbort(null, { signal }) })]);
    await assert.rejects(slack.enviar(args, { ...m, timeoutMs: 15 }), { code: 'SLACK_TIMEOUT' });
});

test('Slack bloqueia envio concorrente para empresa/canal e libera após falha', async t => {
    configurar(t);
    let liberar;
    const m = mock([() => new Promise(resolve => { liberar = resolve; })]);
    const primeiro = slack.enviar(args, m);
    await assert.rejects(slack.enviar(args, mock()), { code: 'SLACK_BUSY' });
    liberar(json({}, 503));
    await assert.rejects(primeiro, { code: 'SLACK_HTTP_ERROR' });
    assert.deepEqual(await slack.enviar(args, mock()), { ok: true });
});

test('Slack sem token ou com PDF inválido não chama API', async t => {
    configurar(t, { SLACK_BOT_TOKEN: undefined });
    const m = mock();
    await assert.rejects(slack.enviar(args, m), { code: 'SLACK_NOT_CONFIGURED' });
    process.env.SLACK_BOT_TOKEN = token;
    await assert.rejects(slack.enviar({ ...args, canal: outroCanal }, m), { code: 'SLACK_CHANNEL_DENIED' });
    await assert.rejects(slack.enviar({ ...args, pdf: Buffer.alloc(0) }, m), { code: 'SLACK_INVALID_PDF' });
    await assert.rejects(slack.enviar({ ...args, pdf: Buffer.alloc(10 * 1024 * 1024 + 1) }, m), { code: 'SLACK_INVALID_PDF' });
    assert.equal(m.calls.length, 0);
});

test('rota Slack HTTP: sessão, isolamento, filtros, PDF real, concorrência, erros e download sem configuração', async t => {
    const consulta = configurar(t);
    const fim = new Date(Date.now() - 60000), inicio = new Date(+fim - 3600000);
    const serie = Array.from({ length: 720 }, (_, i) => ({ id: i + 1, maquina_id: 7, data_hora: new Date(+inicio + i * 5000), valor: i >= 120 && i < 240 ? 95 : 40 }));
    let calls = 0, lookups = 0, payloads = [], aud = [], destino = canal, trocarDestino = false;
    const restore = [];
    function substituir(obj, key, fn) { const old = obj[key]; restore.push(() => obj[key] = old); obj[key] = fn; }
    t.after(() => restore.reverse().forEach(fn => fn()));
    substituir(machines, 'buscarPorId', async (id, emp) => id === 7 && emp === 2 ? [{ id: 7, hostname: 'srv-teste' }] : []);
    substituir(users, 'identificarEmissor', async (id, emp) => { assert.equal(id, 1); assert.equal(emp, 2); return [{ id: 1, nome: 'Emissor', empresaId: 2, empresaNome: 'Empresa teste' }]; });
    substituir(companies, 'buscarConfigSlack', async () => { throw new Error('Relatórios não devem consultar alertas'); });
    consulta.mock.mockImplementation(async empresaId => {
        lookups++;
        assert.equal(empresaId, 2);
        return destino ? [{ canal_relatorios: destino }] : [];
    });
    substituir(monitor, 'serieCpu', async (emp, id, a, b) => { calls++; assert.equal(emp, 2); assert.equal(id, 7); assert.ok((+a === +inicio && +b === +fim) || (+a === +inicio - 3600000 && +b === +inicio)); return +b === +fim ? serie : []; });
    substituir(monitor, 'limitesCpu', async () => [{ nivel_alerta: 'ALERTA', limite: 80 }, { nivel_alerta: 'CRÍTICO', limite: 90 }]);
    const gerarReal = pdf.generateReportPdf;
    substituir(pdf, 'generateReportPdf', async payload => {
        payloads.push(payload);
        const buffer = await gerarReal(payload);
        if (trocarDestino) destino = outroCanal;
        return buffer;
    });
    substituir(console, 'info', (...values) => aud.push(values));
    const httpFetch = globalThis.fetch;
    let m = mock();
    substituir(globalThis, 'fetch', (...a) => m.fetchImpl(...a));
    const app = express(); app.use(express.json()); app.use('/relatorios', require('../src/routes/relatorios'));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const base = `http://127.0.0.1:${server.address().port}/relatorios/cpu/`;
    const cookie = 'aeroguard_session=' + auth.assinar({ id: 1, empresaId: 2, exp: Date.now() + 60000 });
    const body = { archivedCaptureIds: ['121'], empresaId: 3, canal: outroCanal, token: 'NAO-USAR' };
    const post = (path = '7/slack', value = body, autenticado = true, periodo = '1h') => httpFetch(`${base}${path}?periodo=${periodo}&referencia=${encodeURIComponent(fim.toISOString())}&empresaId=3&canal=${outroCanal}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(autenticado ? { cookie } : {}) }, body: JSON.stringify(value) });
    assert.equal((await post('7/slack', body, false)).status, 401);
    assert.equal((await post('8/slack')).status, 403);
    const outraSessao = 'aeroguard_session=' + auth.assinar({ id: 2, empresaId: 3, exp: Date.now() + 60000 });
    assert.equal((await httpFetch(base + '7/slack', { method: 'POST', headers: { cookie: outraSessao, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 403);
    assert.equal((await post('7/slack', body, true, '2h')).status, 400);
    assert.equal((await post('7/slack', {})).status, 400);
    assert.equal(lookups, 0);
    destino = null;
    assert.equal((await post()).status, 403);
    destino = canal;
    delete process.env.SLACK_BOT_TOKEN;
    assert.equal((await post()).status, 503);
    assert.equal(calls, 0); assert.equal(payloads.length, 0); assert.equal(m.calls.length, 0);
    const lookupsBeforeDownload = lookups;
    const dl = await post('7'); assert.equal(dl.status, 200); assert.match(dl.headers.get('content-type'), /application\/pdf/);
    assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    assert.equal(lookups, lookupsBeforeDownload);
    process.env.SLACK_BOT_TOKEN = token;
    const antesDoEnvio = lookups;
    const response = await post(); assert.equal(lookups, antesDoEnvio + 2); assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { mensagem: 'Relatório enviado pelo Slack.' });
    assert.equal(m.calls[1].body.subarray(0, 5).toString(), '%PDF-');
    assert.equal(JSON.parse(m.calls[2].body).channel_id, canal);
    assert.equal(payloads[1].history[0].archived, true);
    assert.deepEqual(payloads[0].indicators, payloads[1].indicators);
    assert.deepEqual(payloads[0].charts, payloads[1].charts);
    m = mock([() => json({}, 429, { 'Retry-After': '23' })]);
    const limit = await post(); assert.equal(limit.status, 429); assert.equal(limit.headers.get('retry-after'), '23');
    assert.equal((await limit.json()).codigo, 'SLACK_RATE_LIMIT');
    m = mock([ticket, sucesso[1], () => { throw new Error(`${token} ${uploadUrl}`); }]);
    const failed = await post(); assert.equal(failed.status, 502);
    const err = await failed.json(); assert.equal(err.codigo, 'SLACK_DELIVERY_UNKNOWN');
    assert.ok(!JSON.stringify(err).includes(token)); assert.ok(!JSON.stringify(aud).includes(token)); assert.ok(!JSON.stringify(aud).includes(uploadUrl));
    let liberar, chegou;
    const iniciado = new Promise(resolve => { chegou = resolve; });
    m = mock([() => new Promise(resolve => { liberar = resolve; chegou(); }), sucesso[1], completo]);
    const primeiro = post(); await iniciado;
    const before = calls;
    try { assert.equal((await post()).status, 503); assert.equal((await post('7')).status, 503); assert.equal(calls, before); }
    finally { liberar(ticket()); }
    assert.equal((await primeiro).status, 200);
    m = mock(); assert.equal((await post()).status, 200);
    assert.ok(aud.some(a => a[1].resultado === 'sucesso'));
    assert.ok(aud.some(a => a[1].resultado === 'falha'));
    m = mock();
    trocarDestino = true;
    const alterado = await post();
    assert.equal(alterado.status, 403);
    assert.equal((await alterado.json()).codigo, 'SLACK_CHANNEL_DENIED');
    assert.equal(m.calls.length, 0);
});
