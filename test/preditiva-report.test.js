const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const service = require('../src/services/preditivaReportService');
const pdf = require('../src/services/reportPdfService');
const auth = require('../src/middlewares/autorizacao');
const machines = require('../src/models/maquinaModel');
const users = require('../src/models/usuarioModel');
const monitor = require('../src/models/monitoramentoModel');
const slack = require('../src/services/slackReportService');

const agora = new Date('2026-12-01T15:00:00Z');

function criarCtx(extra = {}) {
    const f = service.filtros({ referencia: agora.toISOString() }, extra.body || {}, agora);
    const selecionada = {
        id: 7,
        hostname: 'srv-pred-01',
        so: 'Linux',
        estado: 'RISCO_ALTO',
        componente_principal: 'Memória',
        minutos_restantes: 75,
        exposicao_24h: { minutos_em_risco: 42, pico_24h: 88.4 },
        recursos: {
            'Memória': { estado: 'RISCO_ALTO', uso_atual: 78.2, taxa_hora: 2.4, minutos_restantes: 75, margem_limite: 1.8 },
            CPU: { estado: 'SAUDAVEL', uso_atual: 41.0, taxa_hora: 0.3, minutos_restantes: null, margem_limite: 39.0 },
            Disco: { estado: 'ATENCAO', uso_atual: 74.5, taxa_hora: 1.1, minutos_restantes: 300, margem_limite: 5.5 }
        }
    };
    const series = {
        'Memória': [
            { minuto: '2026-12-01 13:00:00', valor: 73.4 },
            { minuto: '2026-12-01 14:00:00', valor: 75.8 },
            { minuto: '2026-12-01 15:00:00', valor: 78.2 }
        ],
        CPU: [{ minuto: '2026-12-01 15:00:00', valor: 41.0 }],
        Disco: [{ minuto: '2026-12-01 15:00:00', valor: 74.5 }]
    };
    const projecoes = {
        'Memória': [
            { minuto: '2026-12-01 16:00:00', valor: 80.6 },
            { minuto: '2026-12-01 17:00:00', valor: 83.0 }
        ],
        CPU: [],
        Disco: []
    };
    return {
        ...f,
        maquina: { id: 7, hostname: 'srv-pred-01' },
        selecionada,
        ranking: [selecionada],
        series,
        projecoes,
        company: { id: 1, name: 'AeroGuard Ops' },
        issuedBy: { id: 3, name: 'Ana Gestora' },
        issuedAt: agora,
        ...extra
    };
}

test('preditivaReportService valida filtros e rejeita entradas inválidas', () => {
    const padrao = service.filtros({}, {}, agora);
    assert.equal(padrao.componente, 'TODOS');
    assert.equal(padrao.incluirFrota, true);

    const custom = service.filtros({}, { componente: 'Memória', incluirFrota: false, referencia: agora.toISOString() }, agora);
    assert.equal(custom.componente, 'Memória');
    assert.equal(custom.incluirFrota, false);

    assert.throws(() => service.filtros({}, { componente: 'GPU' }, agora), /Componente inválido/);
    assert.throws(() => service.filtros({}, { incluirFrota: 'talvez' }, agora), /incluirFrota inválida/);
    assert.throws(() => service.filtros({}, { referencia: '2099-01-01T00:00:00Z' }, agora), /futura/);
});

test('preditivaReportService monta payload v1 completo e gera PDF válido', async () => {
    const payload = service.montar(criarCtx());
    assert.equal(payload.report.type, 'predictive-analysis');
    assert.equal(payload.charts.length, 3);
    assert.equal(payload.tables.length, 2);

    const buffer = await pdf.generateReportPdf(payload);
    assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
    assert.ok(buffer.length > 1000);
});

test('preditivaReportService respeita personalização (componente único e sem ranking da frota)', async () => {
    const payload = service.montar(criarCtx({ body: { componente: 'Memória', incluirFrota: false } }));
    assert.equal(payload.charts.length, 1);
    assert.equal(payload.charts[0].id, 'predictive-memoria');
    assert.equal(payload.tables.length, 1);
    assert.equal(payload.tables[0].id, 'predictive-resources');

    const buffer = await pdf.generateReportPdf(payload);
    assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
});

test('preditivaReportService trata máquina sem telemetria sem falhar', async () => {
    const payload = service.montar(criarCtx({ selecionada: null, ranking: [], series: {}, projecoes: {} }));
    assert.equal(payload.charts.length, 0);
    const buffer = await pdf.generateReportPdf(payload);
    assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
});

test('rotas HTTP /relatorios/preditiva/:maquinaId entregam PDF e enviam pelo Slack', async () => {
    const origSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'segredo-teste-preditiva-32-chars-ok';
    const origBuscar = machines.buscarPorId;
    const origEmissor = users.identificarEmissor;
    const origPrev = monitor.previsoesPorEmpresa;
    const origExp = monitor.exposicaoRisco24hEmpresa;
    const origSerie = monitor.serieMinutoPorMaquina;
    const origDestino = slack.resolverDestino;
    const origEnviar = slack.enviar;

    const envios = [];
    machines.buscarPorId = async (id, empresaId) => (Number(id) === 7 && Number(empresaId) === 1 ? [{ id: 7, hostname: 'srv-pred-01' }] : []);
    users.identificarEmissor = async () => [{ id: 3, nome: 'Ana Gestora', empresaId: 1, empresaNome: 'AeroGuard Ops' }];
    monitor.previsoesPorEmpresa = async () => [
        { maquina_id: 7, hostname: 'srv-pred-01', so: 'Linux', componente: 'Memória', uso_atual: 78.2, taxa_hora: 2.4, minutos_restantes: 75, estado: 'RISCO_ALTO', limite_alerta: 80 }
    ];
    monitor.exposicaoRisco24hEmpresa = async () => [{ maquina_id: 7, minutos_em_risco: 42, pico_24h: 88.4 }];
    monitor.serieMinutoPorMaquina = async () => [{ componente: 'Memória', minuto: '2026-12-01 14:55:00', valor: 78.2 }];
    slack.resolverDestino = async () => 'C_RELATORIOS_TESTE';
    slack.enviar = async args => { envios.push(args); return { ok: true }; };

    const app = express();
    app.use(express.json());
    app.use('/relatorios', require('../src/routes/relatorios'));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const cookie = `aeroguard_session=${auth.assinar({ id: 3, empresaId: 1, exp: Date.now() + 60000 })}`;

    try {
        const semAuth = await fetch(`${base}/relatorios/preditiva/7`, { method: 'POST' });
        assert.equal(semAuth.status, 401);

        const filtroInvalido = await fetch(`${base}/relatorios/preditiva/7`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ componente: 'INVALIDO' })
        });
        assert.equal(filtroInvalido.status, 400);

        const pdfRes = await fetch(`${base}/relatorios/preditiva/7`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ componente: 'Memória', incluirFrota: false })
        });
        assert.equal(pdfRes.status, 200);
        assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/);
        const bytes = Buffer.from(await pdfRes.arrayBuffer());
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');

        const slackRes = await fetch(`${base}/relatorios/preditiva/7/slack`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ componente: 'TODOS', incluirFrota: true })
        });
        assert.equal(slackRes.status, 200);
        const slackJson = await slackRes.json();
        assert.equal(slackJson.mensagem, 'Relatório enviado pelo Slack.');
        assert.equal(envios.length, 1);
        assert.equal(envios[0].filename, 'relatorio-preditiva.pdf');
        assert.equal(envios[0].canal, 'C_RELATORIOS_TESTE');
        assert.equal(envios[0].pdf.subarray(0, 5).toString(), '%PDF-');
    } finally {
        server.closeAllConnections?.();
        server.close();
        process.env.SESSION_SECRET = origSecret;
        machines.buscarPorId = origBuscar;
        users.identificarEmissor = origEmissor;
        monitor.previsoesPorEmpresa = origPrev;
        monitor.exposicaoRisco24hEmpresa = origExp;
        monitor.serieMinutoPorMaquina = origSerie;
        slack.resolverDestino = origDestino;
        slack.enviar = origEnviar;
    }
});
