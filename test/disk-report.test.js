const { test } = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/diskReportService');

function contexto(serie) {
    return {
        empresa: { id: 1, name: 'AeroGuard' },
        emissor: { id: 2, name: 'Ana' },
        maquina: { id: 7, hostname: 'srv-disco-01' },
        resumo: [],
        transferencias: [],
        serie,
        pastas: [],
        inicio: new Date('2026-12-01T00:00:00Z'),
        fim: new Date('2026-12-05T00:00:00Z')
    };
}

test('diskReportService monta relatório sem série de capturas', () => {
    const payload = service.montar(contexto([]));
    assert.equal(payload.dataCoverage.captureCount, 0);
    assert.ok(payload.executiveSummary);
    assert.equal(payload.charts, undefined);
});

test('diskReportService agrega capturas por dia e mantém múltiplos dias no gráfico', () => {
    const payload = service.montar(contexto([
        { data_hora: '2026-12-01T15:00:00Z', valor: 40 },
        { data_hora: '2026-12-01T18:00:00Z', valor: 60 },
        { data_hora: '2026-12-02T15:00:00Z', valor: 70 }
    ]));
    const chart = payload.charts[0];
    assert.equal(chart.series[0].values[0], 50);
    assert.equal(chart.series[0].values[1], 70);
    assert.equal(chart.labels.length, 12);
});
