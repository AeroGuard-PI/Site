const test = require("node:test");
const assert = require("node:assert/strict");
const { gerarProjecao2h } = require("../src/controllers/monitoramentoController");

test("gerarProjecao2h mantem horario local da serie sem deslocamento UTC e vira meia-noite", () => {
    const recursos = {
        "Memória": { uso_atual: 60, taxa_hora: 6, estado: "ATENCAO" },
        CPU: { uso_atual: 30, taxa_hora: 0, estado: "SAUDAVEL" },
        Disco: { uso_atual: 40, taxa_hora: 0, estado: "CALIBRANDO" }
    };

    const projecoes = gerarProjecao2h(recursos, "2026-11-26 23:08:00");

    assert.equal(projecoes["Memória"].length, 13);
    assert.equal(projecoes["Memória"][0].minuto, "2026-11-26 23:08:00");
    assert.equal(projecoes["Memória"][1].minuto, "2026-11-26 23:18:00");
    assert.equal(projecoes["Memória"][6].minuto, "2026-11-27 00:08:00");
    assert.equal(projecoes["Memória"][12].minuto, "2026-11-27 01:08:00");
    for (const ponto of projecoes["Memória"]) {
        assert.equal(ponto.minuto.endsWith("Z"), false);
    }
    assert.equal(projecoes.Disco.length, 0);
});
