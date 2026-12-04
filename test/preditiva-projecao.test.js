const test = require("node:test");
const assert = require("node:assert/strict");
const {
    preditiva,
    gerarProjecao2h,
    montarExposicao24h,
    resumirMaquina,
    compararMaquinasNoRanking,
    enriquecerFrota
} = require("../src/controllers/monitoramentoController");
const monitoramentoModel = require("../src/models/monitoramentoModel");

test("gerarProjecao2h mantem horario local da serie sem deslocamento UTC e vira meia-noite", () => {
    const recursos = {
        "Memória": { uso_atual: 60, taxa_hora: 6, estado: "ATENCAO" },
        CPU: { uso_atual: 30, taxa_hora: 0, estado: "SAUDAVEL" },
        Disco: { uso_atual: 40, taxa_hora: 0, estado: "CALIBRANDO" }
    };

    const projecoes = gerarProjecao2h(recursos, "2026-11-26 23:08:00");

    assert.equal(projecoes["Memória"].length, 121);
    assert.equal(projecoes["Memória"][0].minuto, "2026-11-26 23:08:00");
    assert.equal(projecoes["Memória"][1].minuto, "2026-11-26 23:09:00");
    assert.equal(projecoes["Memória"][60].minuto, "2026-11-27 00:08:00");
    assert.equal(projecoes["Memória"][120].minuto, "2026-11-27 01:08:00");
    for (const ponto of projecoes["Memória"]) {
        assert.equal(ponto.minuto.endsWith("Z"), false);
    }
    assert.equal(projecoes.Disco.length, 0);
});

test("montarExposicao24h retorna zeros seguros quando nao ha registros", () => {
    assert.deepEqual(montarExposicao24h([]), { minutos_em_risco: 0, alertas_24h: 0, pico_24h: null });
    assert.deepEqual(montarExposicao24h(null), { minutos_em_risco: 0, alertas_24h: 0, pico_24h: null });
    assert.deepEqual(montarExposicao24h([{ minutos_em_risco: null, alertas_24h: undefined, pico_24h: null }]), {
        minutos_em_risco: 0,
        alertas_24h: 0,
        pico_24h: null
    });
});

test("montarExposicao24h converte corretamente os totais retornados pelo banco", () => {
    assert.deepEqual(montarExposicao24h([{ minutos_em_risco: "42", alertas_24h: 3 }]), {
        minutos_em_risco: 42,
        alertas_24h: 3,
        pico_24h: null
    });
});

test("montarExposicao24h trata pico_24h valido e rejeita valores invalidos", () => {
    assert.deepEqual(montarExposicao24h([{ minutos_em_risco: 15, alertas_24h: 2, pico_24h: "89.4" }]), {
        minutos_em_risco: 15,
        alertas_24h: 2,
        pico_24h: 89.4
    });
    assert.deepEqual(montarExposicao24h([{ minutos_em_risco: 10, alertas_24h: 1, pico_24h: 95.84 }]), {
        minutos_em_risco: 10,
        alertas_24h: 1,
        pico_24h: 95.8
    });
    assert.deepEqual(montarExposicao24h([{ minutos_em_risco: 0, alertas_24h: 0, pico_24h: -5 }]), {
        minutos_em_risco: 0,
        alertas_24h: 0,
        pico_24h: null
    });
});

test("gerarProjecao2h mantem linha horizontal quando taxa_hora eh negativa", () => {
    const recursos = {
        CPU: { uso_atual: 24.5, taxa_hora: -66.8, estado: "SAUDAVEL" }
    };

    const projecoes = gerarProjecao2h(recursos, "2026-11-27 10:00:00");

    assert.equal(projecoes.CPU.length, 121);
    for (const ponto of projecoes.CPU) {
        assert.equal(ponto.valor, 24.5);
    }
});

test("resumirMaquina calcula margem_limite e destaca recurso mais proximo do limite quando saudavel", () => {
    const resumo = resumirMaquina(4, "SRV-BAGGAGE-01", "Linux", [
        { componente: "CPU", uso_atual: 41.92, taxa_hora: 0.1, limite_alerta: 80, minutos_restantes: null, estado: "SAUDAVEL", diagnostico: "Estável" },
        { componente: "Disco", uso_atual: 54.3, taxa_hora: 0, limite_alerta: 80, minutos_restantes: null, estado: "SAUDAVEL", diagnostico: "Estável" },
        { componente: "Memória", uso_atual: 76.21, taxa_hora: 0.06, limite_alerta: 80, minutos_restantes: null, estado: "SAUDAVEL", diagnostico: "Estável" }
    ]);

    assert.equal(resumo.componente_principal, "Memória");
    assert.equal(resumo.recursos["Memória"].margem_limite, 3.8);
    assert.equal(resumo.recursos.CPU.margem_limite, 38.1);
});

test("gerarProjecao2h usa ultimo minuto proprio de cada componente e ignora data invalida", () => {
    const recursos = {
        "Memória": { uso_atual: 60, taxa_hora: 6, estado: "ATENCAO" },
        CPU: { uso_atual: 30, taxa_hora: 2, estado: "SAUDAVEL" },
        Disco: { uso_atual: 40, taxa_hora: 1, estado: "SAUDAVEL" }
    };

    const projecoes = gerarProjecao2h(recursos, {
        "Memória": "2026-11-27 14:00:00",
        CPU: "2026-11-27 14:30:00",
        Disco: "data-invalida"
    });

    assert.equal(projecoes["Memória"][0].minuto, "2026-11-27 14:00:00");
    assert.equal(projecoes.CPU[0].minuto, "2026-11-27 14:30:00");
    assert.equal(projecoes.Disco.length, 0);
});

test("enriquecerFrota distribui exposicao_24h para todos os servidores", () => {
    const m1 = resumirMaquina(5, "SRV-GATEWAY-02", "Linux", [
        { componente: "CPU", uso_atual: 86.6, taxa_hora: 0.03, limite_alerta: 80, minutos_restantes: 0, estado: "RISCO_ALTO", diagnostico: "Limiar atingido" }
    ]);
    const m2 = resumirMaquina(6, "SRV-BANCO-03", "Linux", [
        { componente: "Memória", uso_atual: 72.9, taxa_hora: 12.7, limite_alerta: 80, minutos_restantes: 34, estado: "RISCO_ALTO", diagnostico: "Rampa contínua" }
    ]);

    enriquecerFrota(
        [m1, m2],
        [{ maquina_id: 5, minutos_em_risco: 341, alertas_24h: 12, pico_24h: 87.7 }]
    );

    assert.deepEqual(m1.exposicao_24h, { minutos_em_risco: 341, alertas_24h: 12, pico_24h: 87.7 });
    assert.deepEqual(m2.exposicao_24h, { minutos_em_risco: 0, alertas_24h: 0, pico_24h: null });
});

test("resumirMaquina ignora prazo de componente saudavel e desempata dois RISCO_ALTO pela menor margem", () => {
    const resumo = resumirMaquina(9, "SRV-PLATO-09", "Linux", [
        { componente: "Memória", uso_atual: 81.0, taxa_hora: 0, limite_alerta: 80, minutos_restantes: null, estado: "RISCO_ALTO", diagnostico: "Acima do limite" },
        { componente: "CPU", uso_atual: 98.0, taxa_hora: 0, limite_alerta: 80, minutos_restantes: null, estado: "RISCO_ALTO", diagnostico: "Uso extremo" },
        { componente: "Disco", uso_atual: 50.0, taxa_hora: 1.5, limite_alerta: 80, minutos_restantes: 1200, estado: "SAUDAVEL", diagnostico: "Estável" }
    ]);

    assert.equal(resumo.componente_principal, "CPU");
    assert.equal(resumo.minutos_restantes, null);
});

test("compararMaquinasNoRanking prioriza rampa iminente antes de estourado e margem curta antes de folga ampla", () => {
    const rampa = { id: 6, hostname: "SRV-BANCO-03", estado: "RISCO_ALTO", minutos_restantes: 34, exposicao_24h: { minutos_em_risco: 0 }, recursos: { "Memória": { uso_atual: 72.9, margem_limite: 7.1 } } };
    const atencao = { id: 10, hostname: "SRV-API-07", estado: "ATENCAO", minutos_restantes: 95, exposicao_24h: { minutos_em_risco: 0 }, recursos: { CPU: { uso_atual: 68, margem_limite: 12 } } };
    const estourado = { id: 5, hostname: "SRV-GATEWAY-02", estado: "RISCO_ALTO", minutos_restantes: 0, exposicao_24h: { minutos_em_risco: 341 }, recursos: { CPU: { uso_atual: 86.6, margem_limite: -6.6 } } };
    const instavel = { id: 11, hostname: "SRV-QUEUE-08", estado: "ATENCAO", minutos_restantes: null, exposicao_24h: { minutos_em_risco: 0 }, recursos: { CPU: { uso_atual: 55, margem_limite: 25 } } };
    const semSinal = { id: 1, hostname: "DESKTOP-OP-01", estado: "SEM_SINAL", minutos_restantes: null, exposicao_24h: { minutos_em_risco: 0 }, recursos: {} };
    const margemCurta = { id: 4, hostname: "SRV-BAGGAGE-01", estado: "SAUDAVEL", minutos_restantes: null, exposicao_24h: { minutos_em_risco: 0 }, recursos: { "Memória": { uso_atual: 76.2, margem_limite: 3.8 } } };
    const folgaAmpla = { id: 7, hostname: "SRV-AUTH-04", estado: "SAUDAVEL", minutos_restantes: null, exposicao_24h: { minutos_em_risco: 0 }, recursos: { "Memória": { uso_atual: 42.5, margem_limite: 37.5 } } };
    const calibrando = { id: 8, hostname: "SRV-CHECKIN-K8S-05", estado: "CALIBRANDO", minutos_restantes: null, exposicao_24h: { minutos_em_risco: 0 }, recursos: { "Memória": { uso_atual: 34.2, margem_limite: 45.8 } } };

    const ordenado = [calibrando, folgaAmpla, semSinal, estourado, instavel, margemCurta, atencao, rampa].sort(compararMaquinasNoRanking);
    assert.deepEqual(
        ordenado.map(function (m) { return m.hostname; }),
        [
            "SRV-BANCO-03",
            "SRV-API-07",
            "SRV-GATEWAY-02",
            "SRV-QUEUE-08",
            "DESKTOP-OP-01",
            "SRV-BAGGAGE-01",
            "SRV-AUTH-04",
            "SRV-CHECKIN-K8S-05"
        ]
    );
});

test("compararMaquinasNoRanking mantem SAUDAVEL antes de CALIBRANDO mesmo com margem menor em calibracao", () => {
    const saudavel = { id: 1, hostname: "SRV-OK", estado: "SAUDAVEL", minutos_restantes: null, exposicao_24h: { minutos_em_risco: 0 }, recursos: { CPU: { margem_limite: 30 } } };
    const calibrando = { id: 2, hostname: "SRV-CAL", estado: "CALIBRANDO", minutos_restantes: null, exposicao_24h: { minutos_em_risco: 0 }, recursos: { CPU: { margem_limite: 2 } } };

    const ordenado = [calibrando, saudavel].sort(compararMaquinasNoRanking);
    assert.equal(ordenado[0].hostname, "SRV-OK");
    assert.equal(ordenado[1].hostname, "SRV-CAL");
});

test("resumirMaquina desempata dois RISCO_ALTO com minutos_restantes 0 pela menor margem", () => {
    const resumo = resumirMaquina(9, "SRV-PLATO-09", "Linux", [
        { componente: "Memória", uso_atual: 81.0, taxa_hora: 0, limite_alerta: 80, minutos_restantes: 0, estado: "RISCO_ALTO", diagnostico: "Limiar atingido (81.0% / 80%)" },
        { componente: "CPU", uso_atual: 98.0, taxa_hora: 0, limite_alerta: 80, minutos_restantes: 0, estado: "RISCO_ALTO", diagnostico: "Limiar atingido (98.0% / 80%)" }
    ]);

    assert.equal(resumo.componente_principal, "CPU");
    assert.equal(resumo.minutos_restantes, 0);
});

test("preditiva valida empresaId, trata frota vazia, retorna selecao com series/projecoes e trata erro 500", async () => {
    function chamarPreditiva(req) {
        return new Promise((resolve) => {
            const resposta = { statusCode: 200, body: null };
            const res = {
                status: function (codigo) {
                    resposta.statusCode = codigo;
                    return res;
                },
                json: function (payload) {
                    resposta.body = payload;
                    resolve(resposta);
                }
            };
            preditiva(req, res);
        });
    }

    const origPrevisoes = monitoramentoModel.previsoesPorEmpresa;
    const origExposicao = monitoramentoModel.exposicaoRisco24hEmpresa;
    const origSerie = monitoramentoModel.serieMinutoPorMaquina;

    try {
        const resInvalido = await chamarPreditiva({ params: { empresaId: "abc" }, query: {} });
        assert.equal(resInvalido.statusCode, 400);

        monitoramentoModel.previsoesPorEmpresa = async () => [];
        monitoramentoModel.exposicaoRisco24hEmpresa = async () => [];
        const resVazio = await chamarPreditiva({ params: { empresaId: "1" }, query: {} });
        assert.equal(resVazio.statusCode, 200);
        assert.deepEqual(resVazio.body.ranking, []);
        assert.equal(resVazio.body.selecionada, null);

        monitoramentoModel.previsoesPorEmpresa = async () => [
            { maquina_id: 5, hostname: "SRV-GATEWAY-02", so: "Linux", componente: "CPU", uso_atual: 86.0, taxa_hora: 2.0, limite_alerta: 80, minutos_restantes: 0, estado: "RISCO_ALTO", diagnostico: "Limiar atingido" }
        ];
        monitoramentoModel.exposicaoRisco24hEmpresa = async () => [
            { maquina_id: 5, minutos_em_risco: 120, alertas_24h: 4, pico_24h: 88.5 }
        ];
        monitoramentoModel.serieMinutoPorMaquina = async () => [
            { componente: "CPU", minuto: "2026-11-27 10:00:00", valor: 86.0 }
        ];
        const resOk = await chamarPreditiva({ params: { empresaId: "1" }, query: { maquinaId: "999" } });
        assert.equal(resOk.statusCode, 200);
        assert.equal(resOk.body.selecionada.id, 5);
        assert.equal(resOk.body.series.CPU.length, 1);
        assert.equal(resOk.body.projecoes.CPU.length, 121);

        monitoramentoModel.previsoesPorEmpresa = async () => {
            throw new Error("falha simulada");
        };
        const resErro = await chamarPreditiva({ params: { empresaId: "1" }, query: {} });
        assert.equal(resErro.statusCode, 500);
    } finally {
        monitoramentoModel.previsoesPorEmpresa = origPrevisoes;
        monitoramentoModel.exposicaoRisco24hEmpresa = origExposicao;
        monitoramentoModel.serieMinutoPorMaquina = origSerie;
    }
});
