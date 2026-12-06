const test = require("node:test");
const assert = require("node:assert/strict");

const contextoService = require("../src/services/preditivaContextoService");
const { calcularConfiancaTendencia } = require("../src/controllers/monitoramentoController");
const { simularCenariosMaquina } = require("../public/js/analise-preditiva");

test("mapearIataParaIcao converte aeroportos brasileiros e retorna null para desconhecido", () => {
    assert.equal(contextoService.mapearIataParaIcao("GRU"), "SBGR");
    assert.equal(contextoService.mapearIataParaIcao("cgh"), "SBSP");
    assert.equal(contextoService.mapearIataParaIcao("ZZZ"), null);
    assert.equal(contextoService.mapearIataParaIcao(null), null);
});

test("classificarClimaAeronautico diferencia VFR normal, IFR adverso, TAF com trovoada e indisponivel", () => {
    const normal = contextoService.classificarClimaAeronautico(
        { fltCat: "VFR", temp: 24.4, wspd: 8, wgst: null, wxString: null },
        null,
        "SBGR"
    );
    assert.equal(normal.disponivel, true);
    assert.equal(normal.nivel_impacto, "BAIXO");
    assert.equal(normal.temperatura_c, 24);
    assert.equal(normal.condicao_humana, "Tempo firme no terminal");

    const adverso = contextoService.classificarClimaAeronautico(
        { fltCat: "IFR", temp: 19, wspd: 14, wgst: 28, wxString: "+TSRA" },
        null,
        "SBGR"
    );
    assert.equal(adverso.nivel_impacto, "ALTO");
    assert.equal(adverso.condicao_humana, "Provável tempestade");

    const baixaVis = contextoService.classificarClimaAeronautico(
        { fltCat: "IFR", temp: 18, wspd: 8, wgst: null, wxString: null },
        null,
        "SBGR"
    );
    assert.equal(baixaVis.nivel_impacto, "MODERADO");
    assert.equal(baixaVis.condicao_humana, "Baixa visibilidade");

    const tafSevero = contextoService.classificarClimaAeronautico(
        { fltCat: "VFR", temp: 26, wspd: 10, wgst: null, wxString: null },
        { rawTAF: "TAF SBGR 052100Z TEMPO 0600/0606 TSRA" },
        "SBGR"
    );
    assert.equal(tafSevero.nivel_impacto, "MODERADO");
    assert.equal(tafSevero.taf_alerta, true);

    const indisponivel = contextoService.classificarClimaAeronautico(null, null, "SBGR");
    assert.equal(indisponivel.disponivel, false);
    assert.equal(indisponivel.nivel_impacto, "INDISPONIVEL");
});

test("selecionarProximoFeriado identifica proximo feriado e ativa janela_pico em ate 3 dias", () => {
    const feriados = [
        { date: "2026-11-15", name: "Proclamação da República" },
        { date: "2026-12-25", name: "Natal" }
    ];

    const distante = contextoService.selecionarProximoFeriado(feriados, new Date(2026, 11, 5));
    assert.equal(distante.disponivel, true);
    assert.equal(distante.nome, "Natal");
    assert.equal(distante.dias_restantes, 20);
    assert.equal(distante.janela_pico, false);

    const proximo = contextoService.selecionarProximoFeriado(feriados, new Date(2026, 11, 23));
    assert.equal(proximo.dias_restantes, 2);
    assert.equal(proximo.janela_pico, true);
});

test("calcularRiscoSlaHora converte referencia USD via PTAX e aplica fallback seguro", () => {
    const comPtax = contextoService.calcularRiscoSlaHora({
        valor: 5.7,
        dataHora: "2026-12-04 13:09:23",
        origem: "Banco Central do Brasil · PTAX",
        fallback: false
    });
    assert.equal(comPtax.valor_hora_usd, 180);
    assert.equal(comPtax.valor_hora_brl, 1026);
    assert.equal(comPtax.fallback_ptax, false);

    const semPtax = contextoService.calcularRiscoSlaHora(null);
    assert.equal(semPtax.cotacao_ptax, 5.5);
    assert.equal(semPtax.valor_hora_brl, 990);
    assert.equal(semPtax.fallback_ptax, true);
});

test("obterContextoOperacional integra clima, feriado e PTAX e resiste a falha de rede", async () => {
    contextoService.limparCacheContexto();
    const contexto = await contextoService.obterContextoOperacional(
        { codigoIATA: "GRU", razao_social: "Aeroporto de Guarulhos", cidade: "Guarulhos", estado: "SP" },
        {
            dataReferencia: new Date(2026, 11, 23),
            requisitarFn: async (url) => {
                if (url.indexOf("/metar") !== -1) {
                    return [{ fltCat: "VFR", temp: 25, wspd: 9 }];
                }
                if (url.indexOf("/taf") !== -1) {
                    throw new Error("timeout simulado");
                }
                if (url.indexOf("brasilapi") !== -1) {
                    return [{ date: "2026-12-25", name: "Natal" }];
                }
                return [];
            },
            obterCotacaoFn: async () => ({ valor: 5.5, dataHora: null, origem: "PTAX Teste", fallback: false })
        }
    );

    assert.equal(contexto.aeroporto.icao, "SBGR");
    assert.equal(contexto.clima.disponivel, true);
    assert.equal(contexto.clima.categoria_voo, "VFR");
    assert.equal(contexto.feriado.nome, "Natal");
    assert.equal(contexto.feriado.janela_pico, true);
    assert.equal(contexto.risco_sla.valor_hora_brl, 990);
});

test("calcularConfiancaTendencia calcula R2 alto para rampa linear e insuficiente para serie curta", () => {
    const rampa = [];
    for (let i = 0; i < 10; i++) {
        rampa.push({ minuto: "2026-12-05 21:0" + i + ":00", valor: 50 + i * 2 });
    }
    const confAlta = calcularConfiancaTendencia(rampa);
    assert.equal(confAlta.r2, 1);
    assert.equal(confAlta.nivel, "ALTA");

    const curta = calcularConfiancaTendencia([{ valor: 50 }, { valor: 51 }]);
    assert.equal(curta.r2, null);
    assert.equal(curta.nivel, "INSUFICIENTE");
});

test("simularCenariosMaquina gera 4 cenarios coerentes e mostra alivio na acao preventiva", () => {
    const maquina = {
        id: 1,
        hostname: "SRV-CHECKIN-01",
        recursos: {
            "Memória": { uso_atual: 72, taxa_hora: 6, limite_alerta: 80 }
        }
    };
    const contexto = {
        risco_sla: { valor_hora_brl: 1000 }
    };

    const cenarios = simularCenariosMaquina(maquina, "Memória", contexto);
    assert.equal(cenarios.length, 4);
    assert.equal(cenarios[0].id, "atual");
    assert.equal(cenarios[0].uso_projetado, 72);
    assert.equal(cenarios[0].estado, "ATENCAO");

    assert.equal(cenarios[2].id, "tempestade");
    assert.equal(cenarios[2].uso_projetado, 82);
    assert.equal(cenarios[2].estado, "RISCO_ALTO");
    assert.equal(cenarios[2].risco_sla_hora_brl, 1000);

    assert.equal(cenarios[3].id, "preventiva");
    assert.equal(cenarios[3].uso_projetado, 57.6);
    assert.equal(cenarios[3].estado, "SAUDAVEL");
    assert.equal(cenarios[3].risco_sla_hora_brl, 0);
});
