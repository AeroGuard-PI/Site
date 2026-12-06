var https = require("https");
var memoriaController = require("../controllers/memoriaController");

var CUSTO_HORA_PARADA_USD = 180;
var CACHE_CLIMA_MS = 30 * 60 * 1000;
var CACHE_CLIMA_FALLBACK_MS = 5 * 60 * 1000;
var CACHE_FERIADOS_MS = 24 * 60 * 60 * 1000;
var CACHE_FERIADOS_FALLBACK_MS = 10 * 60 * 1000;
var TIMEOUT_HTTP_MS = 4000;

var MAPA_IATA_ICAO = {
    GRU: "SBGR",
    CGH: "SBSP",
    GIG: "SBGL",
    SDU: "SBRJ",
    BSB: "SBBR",
    VCP: "SBKP",
    CNF: "SBCF",
    SSA: "SBSV",
    REC: "SBRF",
    POA: "SBPA",
    CWB: "SBCT",
    FOR: "SBFZ",
    BEL: "SBBE",
    FLN: "SBFL",
    MAO: "SBEG",
    NAT: "SBSG",
    MCZ: "SBMO",
    GYN: "SBGO",
    VIX: "SBVT"
};

var cacheClimaPorIcao = {};
var cacheFeriadosPorAno = {};

function mapearIataParaIcao(codigoIata) {
    if (!codigoIata) {
        return null;
    }
    var normalizado = String(codigoIata).trim().toUpperCase();
    if (MAPA_IATA_ICAO[normalizado]) {
        return MAPA_IATA_ICAO[normalizado];
    }
    return null;
}

function requisitarJsonHttps(url, timeoutMs) {
    var limiteTempo = timeoutMs;
    if (!limiteTempo) {
        limiteTempo = TIMEOUT_HTTP_MS;
    }

    return new Promise(function (resolve, reject) {
        var opcoes = {
            headers: {
                "User-Agent": "AeroGuard-Preditiva/1.0 (SPTech-PI-Grupo07)",
                "Accept": "application/json"
            }
        };

        var requisicao = https.get(url, opcoes, function (resposta) {
            var corpo = "";
            resposta.setEncoding("utf8");
            resposta.on("data", function (trecho) {
                corpo += trecho;
            });
            resposta.on("end", function () {
                if (resposta.statusCode < 200 || resposta.statusCode >= 300) {
                    var erroHttp = new Error("HTTP " + resposta.statusCode + " em " + url);
                    erroHttp.statusCode = resposta.statusCode;
                    return reject(erroHttp);
                }
                if (!corpo || !corpo.trim()) {
                    return resolve([]);
                }
                try {
                    var dados = JSON.parse(corpo);
                    resolve(dados);
                } catch (erroJson) {
                    reject(erroJson);
                }
            });
        });

        requisicao.setTimeout(limiteTempo, function () {
            requisicao.destroy(new Error("Tempo limite excedido ao consultar " + url));
        });
        requisicao.on("error", reject);
    });
}

function contemFenomeno(texto, codigos) {
    if (!texto) {
        return false;
    }
    var textoUpper = String(texto).toUpperCase();
    for (var i = 0; i < codigos.length; i++) {
        if (textoUpper.indexOf(codigos[i]) !== -1) {
            return true;
        }
    }
    return false;
}

function classificarClimaAeronautico(metarItem, tafItem, codigoIcao) {
    if (!metarItem) {
        return {
            disponivel: false,
            icao: codigoIcao,
            categoria_voo: null,
            nivel_impacto: "INDISPONIVEL",
            resumo: "Clima aeronáutico indisponível no momento.",
            condicao_humana: "Indisponível",
            efeito_operacional: "boletim meteorológico indisponível",
            temperatura_c: null,
            vento_kt: null,
            rajada_kt: null,
            fenomeno: null,
            taf_alerta: false,
            origem: "AviationWeather.gov (NOAA/NWS)"
        };
    }

    var categoria = "VFR";
    if (metarItem.fltCat) {
        categoria = String(metarItem.fltCat).trim().toUpperCase();
    }

    var temperatura = null;
    if (metarItem.temp !== null && metarItem.temp !== undefined && Number.isFinite(Number(metarItem.temp))) {
        temperatura = Math.round(Number(metarItem.temp));
    }

    var vento = null;
    if (metarItem.wspd !== null && metarItem.wspd !== undefined && Number.isFinite(Number(metarItem.wspd))) {
        vento = Math.round(Number(metarItem.wspd));
    }

    var rajada = null;
    if (metarItem.wgst !== null && metarItem.wgst !== undefined && Number.isFinite(Number(metarItem.wgst))) {
        rajada = Math.round(Number(metarItem.wgst));
    }

    var fenomeno = null;
    if (metarItem.wxString) {
        fenomeno = String(metarItem.wxString).trim();
    }

    var textoTaf = "";
    if (tafItem && tafItem.rawTAF) {
        textoTaf = String(tafItem.rawTAF);
    }

    var temTrovoadaAtual = contemFenomeno(fenomeno, ["TS"]);
    var temTrovoadaTaf = contemFenomeno(textoTaf, ["TS", "TSRA", "+RA"]);
    var temChuvaOuNevoa = contemFenomeno(fenomeno, ["RA", "SH", "FG", "BR", "DZ"]);

    var nivelImpacto = "BAIXO";
    var resumo = "Operação meteorológica normal (" + categoria + ").";

    if (categoria === "LIFR" || temTrovoadaAtual || (rajada !== null && rajada >= 25)) {
        nivelImpacto = "ALTO";
        resumo = "Clima adverso (" + categoria + "): risco elevado de atrasos, remarcações e picos em sistemas do terminal.";
    } else if (categoria === "IFR") {
        nivelImpacto = "MODERADO";
        resumo = "Baixa visibilidade (IFR): acompanhe possíveis atrasos e fila em check-in.";
    } else if (categoria === "MVFR" || temChuvaOuNevoa || temTrovoadaTaf || (vento !== null && vento >= 18)) {
        nivelImpacto = "MODERADO";
        if (temTrovoadaTaf) {
            resumo = "Previsão TAF indica tempo severo nas próximas horas: antecipe margem nos servidores críticos.";
        } else {
            resumo = "Condição meteorológica moderada (" + categoria + "): acompanhe possível aumento de demanda.";
        }
    }

    var condicaoHumana = "Tempo firme no terminal";
    if (temTrovoadaAtual || temTrovoadaTaf) {
        condicaoHumana = "Provável tempestade";
    } else if (categoria === "LIFR" || categoria === "IFR") {
        condicaoHumana = "Baixa visibilidade";
    } else if (temChuvaOuNevoa) {
        condicaoHumana = "Chuva no aeroporto";
    } else if ((rajada !== null && rajada >= 25) || (vento !== null && vento >= 18)) {
        condicaoHumana = "Ventos fortes no pátio";
    } else if (categoria === "MVFR") {
        condicaoHumana = "Tempo instável";
    }

    var efeitoOperacional = "sem pressão climática prevista";
    if (temTrovoadaAtual || temTrovoadaTaf) {
        efeitoOperacional = "atrasos podem gerar pico em check-in";
    } else if (categoria === "LIFR" || categoria === "IFR") {
        efeitoOperacional = "voos sujeitos a atraso e remarcação";
    } else if (temChuvaOuNevoa || (rajada !== null && rajada >= 25) || (vento !== null && vento >= 18)) {
        efeitoOperacional = "monitorar fila nos sistemas do terminal";
    } else if (categoria === "MVFR") {
        efeitoOperacional = "acompanhe possível aumento de demanda";
    }

    return {
        disponivel: true,
        icao: codigoIcao,
        categoria_voo: categoria,
        nivel_impacto: nivelImpacto,
        resumo: resumo,
        condicao_humana: condicaoHumana,
        efeito_operacional: efeitoOperacional,
        temperatura_c: temperatura,
        vento_kt: vento,
        rajada_kt: rajada,
        fenomeno: fenomeno,
        taf_alerta: temTrovoadaTaf,
        origem: "AviationWeather.gov (NOAA/NWS)"
    };
}

function obterClimaAeroporto(codigoIcao, requisitarFn) {
    if (!codigoIcao) {
        return Promise.resolve(classificarClimaAeronautico(null, null, null));
    }

    var agora = Date.now();
    var emCache = cacheClimaPorIcao[codigoIcao];
    if (emCache && emCache.expiraEm > agora) {
        return Promise.resolve(emCache.dados);
    }

    var clienteHttp = requisitarFn;
    if (!clienteHttp) {
        clienteHttp = requisitarJsonHttps;
    }

    var urlMetar = "https://aviationweather.gov/api/data/metar?ids=" + encodeURIComponent(codigoIcao) + "&format=json";
    var urlTaf = "https://aviationweather.gov/api/data/taf?ids=" + encodeURIComponent(codigoIcao) + "&format=json";

    return Promise.all([
        clienteHttp(urlMetar, TIMEOUT_HTTP_MS).catch(function () { return null; }),
        clienteHttp(urlTaf, TIMEOUT_HTTP_MS).catch(function () { return null; })
    ]).then(function (resultados) {
        var metarLista = resultados[0];
        var tafLista = resultados[1];
        var metarItem = null;
        var tafItem = null;

        if (Array.isArray(metarLista) && metarLista.length > 0) {
            metarItem = metarLista[0];
        }
        if (Array.isArray(tafLista) && tafLista.length > 0) {
            tafItem = tafLista[0];
        }

        var clima = classificarClimaAeronautico(metarItem, tafItem, codigoIcao);
        var validade = CACHE_CLIMA_FALLBACK_MS;
        if (clima.disponivel) {
            validade = CACHE_CLIMA_MS;
        }
        cacheClimaPorIcao[codigoIcao] = {
            dados: clima,
            expiraEm: Date.now() + validade
        };
        return clima;
    });
}

function formatarDataIsoLocal(data) {
    var ano = data.getFullYear();
    var mes = String(data.getMonth() + 1).padStart(2, "0");
    var dia = String(data.getDate()).padStart(2, "0");
    return ano + "-" + mes + "-" + dia;
}

function diferencaDiasIso(dataInicioIso, dataFimIso) {
    var partesA = String(dataInicioIso).split("-");
    var partesB = String(dataFimIso).split("-");
    var msA = Date.UTC(Number(partesA[0]), Number(partesA[1]) - 1, Number(partesA[2]));
    var msB = Date.UTC(Number(partesB[0]), Number(partesB[1]) - 1, Number(partesB[2]));
    return Math.round((msB - msA) / 86400000);
}

function selecionarProximoFeriado(listaFeriados, dataReferencia) {
    if (!Array.isArray(listaFeriados) || listaFeriados.length === 0) {
        return {
            disponivel: false,
            nome: null,
            data: null,
            dias_restantes: null,
            janela_pico: false,
            origem: "BrasilAPI · Feriados Nacionais"
        };
    }

    var ref = dataReferencia;
    if (!ref) {
        ref = new Date();
    }
    var hojeIso = formatarDataIsoLocal(ref);
    var escolhido = null;

    for (var i = 0; i < listaFeriados.length; i++) {
        var item = listaFeriados[i];
        if (!item || !item.date || !item.name) {
            continue;
        }
        if (String(item.date) >= hojeIso) {
            if (!escolhido || String(item.date) < String(escolhido.date)) {
                escolhido = item;
            }
        }
    }

    if (!escolhido) {
        return {
            disponivel: false,
            nome: null,
            data: null,
            dias_restantes: null,
            janela_pico: false,
            origem: "BrasilAPI · Feriados Nacionais"
        };
    }

    var diasRestantes = diferencaDiasIso(hojeIso, escolhido.date);
    var janelaPico = false;
    if (diasRestantes >= 0 && diasRestantes <= 3) {
        janelaPico = true;
    }

    return {
        disponivel: true,
        nome: String(escolhido.name),
        data: String(escolhido.date),
        dias_restantes: diasRestantes,
        janela_pico: janelaPico,
        origem: "BrasilAPI · Feriados Nacionais"
    };
}

function buscarFeriadosAno(ano, clienteHttp) {
    var agora = Date.now();
    var emCache = cacheFeriadosPorAno[ano];
    if (emCache && emCache.expiraEm > agora) {
        return Promise.resolve(emCache.dados);
    }

    var url = "https://brasilapi.com.br/api/feriados/v1/" + encodeURIComponent(String(ano));
    return clienteHttp(url, TIMEOUT_HTTP_MS).then(function (lista) {
        if (!Array.isArray(lista)) {
            return [];
        }
        cacheFeriadosPorAno[ano] = {
            dados: lista,
            expiraEm: Date.now() + CACHE_FERIADOS_MS
        };
        return lista;
    }).catch(function () {
        cacheFeriadosPorAno[ano] = {
            dados: [],
            expiraEm: Date.now() + CACHE_FERIADOS_FALLBACK_MS
        };
        return [];
    });
}

function obterProximoFeriado(dataReferencia, requisitarFn) {
    var ref = dataReferencia;
    if (!ref) {
        ref = new Date();
    }
    var clienteHttp = requisitarFn;
    if (!clienteHttp) {
        clienteHttp = requisitarJsonHttps;
    }

    var anoAtual = ref.getFullYear();
    return buscarFeriadosAno(anoAtual, clienteHttp).then(function (listaAtual) {
        var proximo = selecionarProximoFeriado(listaAtual, ref);
        if (proximo.disponivel) {
            return proximo;
        }
        return buscarFeriadosAno(anoAtual + 1, clienteHttp).then(function (listaProximoAno) {
            return selecionarProximoFeriado(listaProximoAno, ref);
        });
    });
}

function calcularRiscoSlaHora(cotacao) {
    var taxaPtax = 5.5;
    var dataHora = null;
    var origem = "Taxa padrão de contingência";
    var fallback = true;

    if (cotacao && Number.isFinite(Number(cotacao.valor)) && Number(cotacao.valor) > 0) {
        taxaPtax = Number(cotacao.valor);
        if (cotacao.dataHora) {
            dataHora = cotacao.dataHora;
        }
        if (cotacao.origem) {
            origem = cotacao.origem;
        }
        fallback = Boolean(cotacao.fallback);
    }

    var valorHoraBrl = Math.round(CUSTO_HORA_PARADA_USD * taxaPtax * 100) / 100;
    return {
        valor_hora_brl: valorHoraBrl,
        valor_hora_usd: CUSTO_HORA_PARADA_USD,
        cotacao_ptax: Math.round(taxaPtax * 10000) / 10000,
        data_hora_ptax: dataHora,
        origem_ptax: origem,
        fallback_ptax: fallback
    };
}

function obterContextoOperacional(aeroporto, dependencias) {
    var deps = dependencias || {};
    var clienteHttp = deps.requisitarFn || requisitarJsonHttps;
    var obterCotacao = deps.obterCotacaoFn || memoriaController.obterCotacaoDolar;
    var dataRef = deps.dataReferencia || new Date();

    var codigoIata = null;
    var razaoSocial = null;
    var cidade = null;
    var estado = null;
    if (aeroporto) {
        if (aeroporto.codigoIATA) {
            codigoIata = String(aeroporto.codigoIATA).trim().toUpperCase();
        }
        if (aeroporto.razao_social) {
            razaoSocial = String(aeroporto.razao_social);
        }
        if (aeroporto.cidade) {
            cidade = String(aeroporto.cidade);
        }
        if (aeroporto.estado) {
            estado = String(aeroporto.estado);
        }
    }

    var codigoIcao = mapearIataParaIcao(codigoIata);

    return Promise.all([
        obterClimaAeroporto(codigoIcao, clienteHttp),
        obterProximoFeriado(dataRef, clienteHttp),
        obterCotacao().catch(function () { return null; })
    ]).then(function (lote) {
        var clima = lote[0];
        var feriado = lote[1];
        var cotacao = lote[2];

        return {
            aeroporto: {
                iata: codigoIata,
                icao: codigoIcao,
                nome: razaoSocial,
                cidade: cidade,
                estado: estado
            },
            clima: clima,
            feriado: feriado,
            risco_sla: calcularRiscoSlaHora(cotacao)
        };
    });
}

function limparCacheContexto() {
    cacheClimaPorIcao = {};
    cacheFeriadosPorAno = {};
}

module.exports = {
    CUSTO_HORA_PARADA_USD: CUSTO_HORA_PARADA_USD,
    mapearIataParaIcao: mapearIataParaIcao,
    classificarClimaAeronautico: classificarClimaAeronautico,
    selecionarProximoFeriado: selecionarProximoFeriado,
    calcularRiscoSlaHora: calcularRiscoSlaHora,
    obterContextoOperacional: obterContextoOperacional,
    limparCacheContexto: limparCacheContexto
};
