const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const auth = require('../src/middlewares/autorizacao');
const machines = require('../src/models/maquinaModel');
const users = require('../src/models/usuarioModel');
const companies = require('../src/models/empresaModel');
const memory = require('../src/models/memoriaModel');
const monitor = require('../src/models/monitoramentoModel');
const calculations = require('../src/controllers/memoriaController');
const pdf = require('../src/services/reportPdfService');

const canal = 'C00000002';
const uploadUrl = 'https://files.slack.com/upload/v1/TESTE';
const fileId = 'F123ABC456';
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });

async function preparar(t) {
    const vars = { SESSION_SECRET: 'segredo-de-teste', SLACK_BOT_TOKEN: 'token-de-teste' };
    const anteriores = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
    Object.assign(process.env, vars);
    t.after(() => {
        for (const [k, v] of Object.entries(anteriores)) v === undefined ? delete process.env[k] : process.env[k] = v;
    });
    const httpFetch = globalThis.fetch;
    const estado = { canal, falhaSlack: null, consultasCanal: 0, chamadas: [], payloads: [] };
    const fim = new Date(Date.now() - 60000);
    const linhas = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, data_hora: new Date(+fim - (11 - i) * 5000), valor: 40 + i, unidade: '%' }));
    t.mock.method(machines, 'buscarPorId', async (id, empresa) => Number(id) === 7 && empresa === 2 ? [{ id: 7, hostname: 'srv-ram' }] : []);
    t.mock.method(users, 'identificarEmissor', async (id, empresaId) => {
        assert.equal(id, 1); assert.equal(empresaId, 2);
        return [{ id, nome: 'Operador', empresaId, empresaNome: 'Empresa de exemplo' }];
    });
    t.mock.method(companies, 'buscarCanalRelatorios', async empresaId => {
        assert.equal(empresaId, 2);
        estado.consultasCanal++;
        return estado.canal ? [{ canal_relatorios: estado.canal }] : [];
    });
    t.mock.method(memory, 'serieEficiencia', async () => linhas.map((l, i) => ({ data_hora: l.data_hora, processos_ativos: 100 + i * 2, uso_memoria: l.valor })));
    t.mock.method(monitor, 'seriePorComponente', async (empresaId, maquinaId, componente) => {
        assert.equal(empresaId, 2); assert.equal(maquinaId, 7); assert.equal(componente, 'Memória');
        return linhas;
    });
    t.mock.method(memory, 'ramTotal', async () => ({ valor: 16, data_hora: fim }));
    t.mock.method(memory, 'limitesMemoria', async () => ({ alerta: 80, critico: 90 }));
    t.mock.method(calculations, 'obterCotacaoDolar', async () => ({ valor: 5.5, dataHora: fim.toISOString(), origem: 'Cotação de exemplo', fallback: false }));
    const gerarReal = pdf.generateReportPdf;
    t.mock.method(pdf, 'generateReportPdf', async payload => {
        estado.payloads.push(payload);
        return gerarReal(payload);
    });
    t.mock.method(console, 'info', () => {});
    t.mock.method(console, 'warn', () => {});
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        estado.chamadas.push({ url, ...options });
        if (estado.falhaSlack) return json({ ok: false, error: estado.falhaSlack.error }, estado.falhaSlack.status, { 'Retry-After': '23' });
        if (url === 'https://slack.com/api/files.getUploadURLExternal') return json({ ok: true, upload_url: uploadUrl, file_id: fileId });
        if (url === uploadUrl) return new Response('OK');
        assert.equal(url, 'https://slack.com/api/files.completeUploadExternal');
        return json({ ok: true, files: [{ id: fileId }] });
    });
    const app = express(); app.use(express.json()); app.use('/memoria', require('../src/routes/memoria'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const cookie = 'aeroguard_session=' + auth.assinar({ id: 1, empresaId: 2, exp: Date.now() + 60000 });
    const post = (slack = true, { maquina = 7, sessao = cookie, periodo = '1h' } = {}) => httpFetch(
        `http://127.0.0.1:${server.address().port}/memoria/relatorio/${maquina}${slack ? '/slack' : ''}?periodo=${periodo}&referencia=${encodeURIComponent(fim.toISOString())}`,
        { method: 'POST', headers: { Cookie: sessao, 'Content-Type': 'application/json' }, body: JSON.stringify({ empresaId: 3, canal: 'C00000003' }) }
    );
    return { estado, post };
}

test('envia PDF de RAM ao canal resolvido assincronamente para a empresa autenticada', async t => {
    const { estado, post } = await preparar(t);
    assert.equal((await post(true, { sessao: '' })).status, 401);
    assert.equal((await post(true, { maquina: 8 })).status, 403);
    assert.equal(estado.consultasCanal, 0);
    const resposta = await post();
    assert.equal(resposta.status, 200);
    assert.deepEqual(await resposta.json(), { mensagem: 'Relatório enviado pelo Slack.' });
    assert.equal(resposta.headers.get('cache-control'), 'no-store');
    assert.equal(estado.payloads[0].report.type, 'memory-efficiency');
    assert.equal(estado.payloads[0].company.id, 2);
    assert.equal(estado.consultasCanal, 2);
    assert.equal(estado.chamadas.length, 3);
    assert.equal(estado.chamadas[1].body.subarray(0, 5).toString(), '%PDF-');
    assert.ok(estado.chamadas[1].body.length > 10000);
    assert.equal(JSON.parse(estado.chamadas[2].body).channel_id, canal);
});

test('RAM recusa canal ausente e token ausente antes de gerar PDF e libera o gerador', async t => {
    const { estado, post } = await preparar(t);
    estado.canal = null;
    const semCanal = await post();
    assert.equal(semCanal.status, 403);
    assert.equal((await semCanal.json()).codigo, 'SLACK_CHANNEL_DENIED');
    estado.canal = canal;
    delete process.env.SLACK_BOT_TOKEN;
    const semToken = await post();
    assert.equal(semToken.status, 503);
    assert.equal((await semToken.json()).codigo, 'SLACK_NOT_CONFIGURED');
    assert.equal(estado.payloads.length, 0);
    assert.equal(estado.chamadas.length, 0);
    process.env.SLACK_BOT_TOKEN = 'token-de-teste';
    assert.equal((await post()).status, 200);
});

test('RAM preserva código e Retry-After do Slack e permite envio após falha', async t => {
    const { estado, post } = await preparar(t);
    estado.falhaSlack = { error: 'ratelimited', status: 429 };
    const limite = await post();
    assert.equal(limite.status, 429);
    assert.equal(limite.headers.get('retry-after'), '23');
    assert.equal((await limite.json()).codigo, 'SLACK_RATE_LIMIT');
    assert.equal(estado.chamadas.length, 1);
    estado.falhaSlack = null;
    assert.equal((await post()).status, 200);
    assert.equal((await post(true, { periodo: '2h' })).status, 400);
});

test('download de RAM gera PDF sem consultar Slack nem exigir token ou canal', async t => {
    const { estado, post } = await preparar(t);
    estado.canal = null;
    delete process.env.SLACK_BOT_TOKEN;
    const resposta = await post(false);
    assert.equal(resposta.status, 200);
    assert.match(resposta.headers.get('content-type'), /application\/pdf/);
    assert.match(resposta.headers.get('content-disposition'), /relatorio-memoria-ram\.pdf/);
    assert.equal(Buffer.from(await resposta.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    assert.equal(estado.consultasCanal, 0);
    assert.equal(estado.chamadas.length, 0);
});
