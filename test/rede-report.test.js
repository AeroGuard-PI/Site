const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const report = require('../src/services/redeReportService');
const pdf = require('../src/services/reportPdfService');
const slack = require('../src/services/slackReportService');
const auth = require('../src/middlewares/autorizacao');
const monitor = require('../src/controllers/redeController');
const users = require('../src/models/usuarioModel');
const { analisarRede } = require('../src/models/analiseRede');
const { analisarSinais } = require('../src/models/analiseSinaisRede');
const inicio = '2026-11-29T10:00:00.000Z', fim = '2026-11-29T11:00:00.000Z';
const contexto = { company: { id: 2, name: 'Empresa de exemplo' }, issuedBy: { id: 1, name: 'Operador' } };

function dados(fonte = 'AMPLIADA') {
    const linhas = fonte === 'AMPLIADA' ? [
        { inicio_em: inicio, coletado_em: '2026-11-29T10:00:05.000Z', recebido_em: '2026-11-29T10:00:05.000Z',
            duracao_ns: 5e9, delta_rx_bytes: 2500, delta_tx_bytes: 0, estado_operacional: 'UP',
            delta_rx_erros: 0, delta_tx_erros: 0, delta_rx_descartes: 0 },
        { inicio_em: '2026-11-29T10:30:00.000Z', coletado_em: '2026-11-29T10:30:05.000Z',
            duracao_ns: 5e9, delta_rx_bytes: 10000, delta_tx_bytes: 2500, estado_operacional: 'UP',
            delta_rx_erros: 2, delta_tx_erros: 0, delta_rx_descartes: 1 }
    ] : [{ tipo: 'Download - eth0', valor: 0.004, data_hora: '2026-11-29T10:00:05.000Z' }];
    return { selecao: { maquinaId: 7, hostname: 'srv-rede', interface: 'eth0' }, periodo: { id: '1h', inicio, fim },
        fonte, geradoEm: fim, ...analisarRede(linhas, fonte, inicio, fim), ...analisarSinais([], [], [], inicio, fim) };
}

test('adaptador preserva números, zeros, cobertura observada e identidade do emissor', () => {
    const d = dados(), p = report.montar(d, contexto);
    assert.deepEqual(p.company, contexto.company);
    assert.deepEqual(p.issuedBy, contexto.issuedBy);
    assert.deepEqual(p.period, { start: inicio, end: fim });
    assert.equal(p.indicators.find(i => i.key === 'network.tx_current').value, 0.004);
    assert.equal(p.indicators.find(i => i.key === 'network.rx_volume').value, 0.0125);
    assert.equal(p.dataCoverage.captureCount, 2);
    assert.equal(p.dataCoverage.ratio, 10 / 3600);
    assert.equal(p.dataCoverage.expectedCaptureCount, null);
    assert.equal(p.tables.find(t => t.id === 'network-tcp').rows[0][1], null);
});

test('histórico básico mantém cobertura, volume e filas desconhecidas como null', async () => {
    const p = report.montar(dados('BASICA'), contexto);
    assert.equal(p.dataCoverage.ratio, null);
    assert.equal(p.indicators.find(i => i.key === 'network.rx_volume').value, null);
    assert.ok(p.limitations.some(l => l.includes('histórico básico')));
    const definition = JSON.stringify(pdf.buildDefinition(p));
    assert.match(definition, /Cobertura: —/);
    assert.equal((await pdf.generateReportPdf(p)).subarray(0, 5).toString(), '%PDF-');
});

test('gráfico usa tempo real, conserva lacuna e desenha taxas abaixo de 1 Mbps', () => {
    const p = report.montar(dados(), contexto), chart = p.charts[0];
    assert.equal(chart.labels[0], inicio);
    assert.equal(chart.labels.at(-1), fim);
    assert.ok(chart.series[0].values.slice(1, -1).includes(null));
    const svg = pdf.buildDefinition(p).content.flatMap(c => c.stack || [c]).find(c => c.svg)?.svg;
    assert.ok(svg);
    assert.match(svg, /0,016/);
    const circles = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="1.7" fill="#023774"/g)];
    assert.equal([...svg.matchAll(/fill="#7697b8"\/>/g)].length, 2);
    assert.equal(circles.length, 2);
    assert.ok(Number(circles[0][1]) < 40);
    assert.ok(Number(circles[1][1]) > 270 && Number(circles[1][1]) < 290);
});

test('pressão TCP produz recomendação de investigação e não diagnóstico de ataque', () => {
    const d = dados();
    Object.assign(d.tcp, { pressao: true, pressaoEm: '2026-11-29T10:30:00.000Z', descartes: 25, filaExcedida: 7 });
    const p = report.montar(d, contexto);
    assert.ok(p.diagnostics.some(i => i.classification === 'Pressão nas filas TCP'));
    assert.ok(p.recommendations.some(i => i.text.includes('logs do serviço')));
    assert.ok(!p.diagnostics.some(i => /DDoS|ataque detectado/i.test(i.text)));
});

test('relatório de rede usa o serviço do grupo, filtros congelados e download independente do Slack', async t => {
    process.env.SESSION_SECRET = 'segredo-ficticio';
    const captured = [], payloads = [], envios = [];
    const gerarReal = pdf.generateReportPdf;
    let liberar, iniciar, destinoDisponivel = true, consultasDestino = 0;
    const iniciado = new Promise(resolve => { iniciar = resolve; });
    const render = t.mock.method(pdf, 'generateReportPdf', payload => {
        payloads.push(payload);
        return new Promise((resolve, reject) => {
            liberar = () => gerarReal(payload).then(resolve, reject);
            iniciar();
        });
    });
    t.mock.method(monitor, 'consultarRede', async (empresa, query) => {
        captured.push({ empresa, query });
        return dados();
    });
    t.mock.method(users, 'identificarEmissor', async (id, empresaId) => [{ id, empresaId, nome: 'Operador', empresaNome: 'Empresa de exemplo' }]);
    t.mock.method(slack, 'resolverDestino', async empresaId => {
        consultasDestino++;
        assert.equal(empresaId, 2);
        if (!destinoDisponivel) throw Object.assign(new Error('Envio pelo Slack não configurado.'), { code: 'SLACK_NOT_CONFIGURED', status: 503, slackReportError: true });
        return 'C00000002';
    });
    const envio = t.mock.method(slack, 'enviar', async args => {
        envios.push(args);
        throw Object.assign(new Error('Permissões do aplicativo Slack inválidas.'), { code: 'SLACK_CREDENTIALS', status: 503, slackReportError: true });
    });
    const app = express(); app.use(express.json()); app.use('/monitoramento/redes', require('../src/routes/redes'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const url = `http://127.0.0.1:${server.address().port}`;
    const cookie = `aeroguard_session=${auth.assinar({ id: 1, empresaId: 2, exp: Date.now() + 60000 })}`;
    const route = '/monitoramento/redes/2/relatorios';
    const query = `?maquinaId=7&interface=eth0&periodo=1h&inicio=${inicio}&fim=${fim}&canal=C00000003`;
    const post = (path, sessao = cookie) => fetch(url + path + query, {
        method: 'POST', headers: { Cookie: sessao, 'Content-Type': 'application/json' },
        body: JSON.stringify({ empresaId: 3, canal: 'C00000003', token: 'ignorar' })
    });
    assert.equal((await post(route, '')).status, 401);
    assert.equal((await post('/monitoramento/redes/3/relatorios')).status, 403);
    assert.equal(consultasDestino, 0);
    assert.equal(captured.length, 0);
    const primeiro = post(route + '/slack');
    await iniciado;
    try {
        assert.equal((await post(route)).status, 503);
        assert.equal((await post(route + '/slack')).status, 503);
    } finally { liberar(); }
    const falha = await primeiro;
    assert.equal(falha.status, 503);
    assert.equal((await falha.json()).codigo, 'SLACK_CREDENTIALS');
    assert.equal(envios[0].canal, 'C00000002');
    assert.equal(envios[0].empresaId, 2);
    assert.equal(envios[0].pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(captured[0].query.inicio, inicio);
    assert.equal(captured[0].query.fim, fim);
    render.mock.mockImplementation(async payload => { payloads.push(payload); return gerarReal(payload); });
    destinoDisponivel = false;
    const antesDownload = consultasDestino;
    const download = await post(route);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('cache-control'), 'no-store');
    assert.match(download.headers.get('content-type'), /application\/pdf/);
    assert.equal(Buffer.from(await download.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    assert.equal(consultasDestino, antesDownload);
    assert.deepEqual(payloads[0].indicators, payloads[1].indicators);
    assert.deepEqual(payloads[0].charts, payloads[1].charts);
    assert.equal((await post(route + '/slack')).status, 503);
    destinoDisponivel = true;
    envio.mock.mockImplementation(async args => { envios.push(args); return { ok: true }; });
    const sucesso = await post(route + '/slack');
    assert.equal(sucesso.status, 200);
    assert.deepEqual(await sucesso.json(), { mensagem: 'Relatório enviado pelo Slack.' });
});
