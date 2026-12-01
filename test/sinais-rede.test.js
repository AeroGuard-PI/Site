const test = require("node:test");
const assert = require("node:assert/strict");
const { analisarSinais } = require("../src/models/analiseSinaisRede");
const base = Date.parse("2026-11-27T12:00:00Z");
const iso = s => new Date(base + s * 1000).toISOString();

test("pacotes preservam zeros, direções, picos e duração de uma coleta por minuto", () => {
    const leituras = [60, 120, 240].flatMap((s, i) => [
        { tipo: "RX pps - eth0", valor: [10, 40, 0][i], data_hora: iso(s) },
        { tipo: "TX pps - eth0", valor: 2, data_hora: iso(s) }
    ]);
    const intervalos = [60, 120, 240].map(s => ({ coletado_em: iso(s), inicio_em: iso(s - 60) }));
    const a = analisarSinais(leituras, [], [], iso(0), iso(300), intervalos);
    assert.equal(a.pacotes.rxAtual, 0);
    assert.equal(a.pacotes.picoRx, 40);
    assert.equal(a.pacotes.picoRxEm, iso(120));
    assert.equal(a.pacotes.serie.filter(p => p.rx === null).length, 1);
    assert.equal(a.tcp.estabelecidas, null);
    assert.equal(a.tcp.pressao, null);
});

test("totais TCP não duplicam descartes e estouros nem inventam ausência de pressão", () => {
    const resumos = [
        { tipo: "TCP ESTABLISHED", atual: 12, atualizadoEm: iso(10) },
        { tipo: "TCP SYN-RECV", atual: 2, pico: 90, picoEm: iso(5), atualizadoEm: iso(10) },
        { tipo: "TCP ListenDrops", total: 7, ocorrencias: 1, atualizadoEm: iso(10), ultimaOcorrenciaEm: iso(5) },
        { tipo: "TCP ListenOverflows", total: 3, ocorrencias: 1, atualizadoEm: iso(10) }
    ];
    const a = analisarSinais([], resumos, [{ tipo: "TCP ListenDrops", valor: 7, data_hora: iso(5) }], iso(0), iso(20));
    assert.equal(a.tcp.estabelecidas, 12);
    assert.equal(a.tcp.descartes, 7);
    assert.equal(a.tcp.filaExcedida, 3);
    assert.equal(a.tcp.totalOcorrencias, 2);
    assert.equal(a.tcp.pressao, true);
    assert.equal(a.tcp.pressaoEm, iso(5));
    assert.equal(a.ocorrencias[0].origem, "TCP da máquina");
    assert.equal(a.pacotes.rxAtual, null);
    assert.equal(analisarSinais([], [resumos[2]], [], iso(0), iso(20)).tcp.pressao, true);
    assert.equal(analisarSinais([], [{ ...resumos[2], total: 0 }], [], iso(0), iso(20)).tcp.pressao, null);
});

test("as leituras e ocorrências fora da janela não entram na análise", () => {
    const a = analisarSinais([{ tipo: "RX pps - eth0", valor: 30, data_hora: iso(30) }], [],
        [{ tipo: "TCP ListenDrops", valor: 2, data_hora: iso(30) }], iso(0), iso(20));
    assert.equal(a.pacotes.picoRx, null);
    assert.deepEqual(a.ocorrencias, []);
});
