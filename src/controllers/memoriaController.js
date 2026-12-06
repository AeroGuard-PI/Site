var memoriaModel = require("../models/memoriaModel");
var monitoramentoModel = require("../models/monitoramentoModel");
var https = require("https");

var periodosHoras = { "1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720 };
var precosAwsMensaisUsd = Object.freeze({ 2: 16, 4: 32, 8: 64, 16: 128, 32: 256 });
var capacidadesAws = Object.keys(precosAwsMensaisUsd).map(Number).sort(function (a, b) { return a - b; });
var cotacaoPadraoUsdBrl = 5.5;
var validadeCacheCotacaoMs = 4 * 60 * 60 * 1000;
var validadeFallbackCotacaoMs = 5 * 60 * 1000;
var cacheCotacao = null;
var requisicaoCotacao = null;

function formatarDataBcb(data) {
    var partes = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Sao_Paulo",
        month: "2-digit",
        day: "2-digit",
        year: "numeric"
    }).formatToParts(data).reduce(function (resultado, parte) {
        resultado[parte.type] = parte.value;
        return resultado;
    }, {});
    return partes.month + "-" + partes.day + "-" + partes.year;
}

function consultarCotacaoBcb() {
    var fim = new Date();
    var inicio = new Date(fim.getTime() - 7 * 24 * 60 * 60 * 1000);
    var endpoint = "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/"
        + "CotacaoDolarPeriodo(dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)";
    var parametros = new URLSearchParams({
        "@dataInicial": "'" + formatarDataBcb(inicio) + "'",
        "@dataFinalCotacao": "'" + formatarDataBcb(fim) + "'",
        "$select": "dataHoraCotacao,cotacaoVenda",
        "$top": "100",
        "$format": "json"
    });
    var url = endpoint + "?" + parametros.toString();

    return new Promise(function (resolve, reject) {
        var requisicao = https.get(url, function (resposta) {
            var corpo = "";
            resposta.setEncoding("utf8");
            resposta.on("data", function (trecho) { corpo += trecho; });
            resposta.on("end", function () {
                if (resposta.statusCode < 200 || resposta.statusCode >= 300) {
                    var erroHttp = new Error("Banco Central respondeu com HTTP " + resposta.statusCode + (corpo ? ": " + corpo.slice(0, 300) : ""));
                    erroHttp.statusCode = resposta.statusCode;
                    erroHttp.respostaBcb = corpo.slice(0, 300);
                    return reject(erroHttp);
                }
                try {
                    var dados;
                    try {
                        dados = JSON.parse(corpo);
                    } catch (erroJson) {
                        erroJson.respostaInvalida = true;
                        erroJson.statusCode = resposta.statusCode;
                        erroJson.respostaBcb = corpo.slice(0, 300);
                        throw erroJson;
                    }
                    var cotacaoMaisRecente = (dados.value || []).filter(function (item) {
                        return Number.isFinite(Number(item.cotacaoVenda))
                            && Number(item.cotacaoVenda) > 0;
                    }).sort(function (a, b) {
                        return new Date(b.dataHoraCotacao).getTime() - new Date(a.dataHoraCotacao).getTime();
                    })[0];
                    if (!cotacaoMaisRecente) {
                        var erroSemCotacao = new Error("Nenhuma cotação PTAX válida foi encontrada nos últimos sete dias.");
                        erroSemCotacao.statusCode = resposta.statusCode;
                        erroSemCotacao.respostaBcb = corpo.slice(0, 300);
                        return reject(erroSemCotacao);
                    }
                    resolve({
                        valor: Number(cotacaoMaisRecente.cotacaoVenda),
                        dataHora: cotacaoMaisRecente.dataHoraCotacao,
                        origem: "Banco Central do Brasil · PTAX",
                        fallback: false
                    });
                } catch (erro) {
                    reject(erro);
                }
            });
        });
        requisicao.setTimeout(4000, function () {
            requisicao.destroy(new Error("Tempo limite ao consultar a cotação PTAX."));
        });
        requisicao.on("error", reject);
    });
}

function obterCotacaoDolar() {
    var agora = Date.now();
    if (cacheCotacao && cacheCotacao.expiraEm > agora) return Promise.resolve(cacheCotacao.dados);
    if (requisicaoCotacao) return requisicaoCotacao;

    var consulta = consultarCotacaoBcb().then(function (cotacao) {
        cacheCotacao = { dados: cotacao, expiraEm: Date.now() + validadeCacheCotacaoMs };
        return cotacao;
    }).catch(function (erro) {
        var status = erro.statusCode == null ? "indisponível" : erro.statusCode;
        var resposta = erro.respostaBcb ? erro.respostaBcb : "sem corpo de resposta";
        console.warn(
            "Não foi possível atualizar a cotação PTAX; usando a taxa padrão de R$ 5,50.",
            "HTTP " + status + "; resposta: " + resposta + "; detalhe: " + erro.message
        );
        var fallback = {
            valor: cotacaoPadraoUsdBrl,
            dataHora: null,
            origem: "Taxa padrão de contingência",
            fallback: true
        };
        cacheCotacao = { dados: fallback, expiraEm: Date.now() + validadeFallbackCotacaoMs };
        return fallback;
    });
    requisicaoCotacao = consulta.then(function (cotacao) {
        requisicaoCotacao = null;
        return cotacao;
    }, function (erro) {
        requisicaoCotacao = null;
        throw erro;
    });
    return requisicaoCotacao;
}

function versaoFinanceira(limites, cotacao) {
    return (limites.versao || "") + "|usdbrl:" + cotacao.valor;
}

function idValido(valor) {
    return Number.isInteger(Number(valor)) && Number(valor) > 0;
}

function obterJanela(periodo) {
    var chave = periodosHoras[periodo] ? periodo : "6h";
    var fim = new Date();
    var inicio = new Date(fim.getTime() - periodosHoras[chave] * 60 * 60 * 1000);
    return { chave: chave, inicio: inicio, fim: fim };
}

function calcularPercentil95(linhas) {
    var valores = linhas.map(function (linha) { return Number(linha.valor); })
        .filter(Number.isFinite)
        .sort(function (a, b) { return a - b; });
    if (!valores.length) return null;
    return valores[Math.ceil(0.95 * valores.length) - 1];
}

var frequenciaCapturaMemoriaMs = 5000;
var toleranciaLacunaMemoria = 1.5;

function normalizarCapturasMemoria(linhas, inicio, fim, amostrasP95) {
    var inicioMs = new Date(inicio).getTime();
    var fimMs = new Date(fim).getTime();
    var ocorrenciasP95 = new Map();
    (amostrasP95 || []).forEach(function (linha) {
        var valor = Number(linha.valor);
        if (Number.isFinite(valor) && valor >= 0 && valor <= 100) {
            ocorrenciasP95.set(valor, (ocorrenciasP95.get(valor) || 0) + 1);
        }
    });
    return (linhas || []).map(function (linha) {
        var timestamp = new Date(linha.data_hora).getTime();
        var valor = Number(linha.valor);
        if (linha.unidade !== "%" || !Number.isFinite(timestamp) || timestamp < inicioMs || timestamp > fimMs
            || !Number.isFinite(valor) || valor < 0 || valor > 100 || !ocorrenciasP95.get(valor)) return null;
        ocorrenciasP95.set(valor, ocorrenciasP95.get(valor) - 1);
        return { valor: valor, data_hora: linha.data_hora, timestamp: timestamp };
    }).filter(Boolean).sort(function (a, b) { return a.timestamp - b.timestamp; });
}

function calcularDistribuicaoTempo(linhas, limites) {
    var capturas = linhas || [];
    var alerta = numeroValido(limites && limites.alerta);
    var critico = numeroValido(limites && limites.critico);
    var alertaDisponivel = alerta !== null && alerta >= 0 && alerta <= 100;
    var criticoDisponivel = alertaDisponivel && critico !== null && critico > alerta && critico <= 100;
    var faixas = {
        operacaoNormal: { tempoMs: 0, capturas: 0, percentual: null },
        alerta: { tempoMs: 0, capturas: 0, percentual: null },
        critica: { tempoMs: 0, capturas: 0, percentual: null }
    };
    var limiteLacunaMs = frequenciaCapturaMemoriaMs * toleranciaLacunaMemoria;
    var tempoTotalMonitoradoMs = 0;
    var maiorEpisodioAcimaAlertaMs = 0;
    var episodioAcimaAlertaMs = 0;

    function faixaDoValor(valor) {
        if (!alertaDisponivel) return null;
        if (valor < alerta) return "operacaoNormal";
        if (criticoDisponivel && valor >= critico) return "critica";
        return "alerta";
    }

    capturas.forEach(function (captura) {
        var faixa = faixaDoValor(captura.valor);
        if (faixa) faixas[faixa].capturas += 1;
    });

    for (var i = 0; i < capturas.length - 1; i += 1) {
        var atual = capturas[i];
        var proxima = capturas[i + 1];
        var intervaloMs = proxima.timestamp - atual.timestamp;
        var faixaAtual = faixaDoValor(atual.valor);
        if (!(intervaloMs > 0 && intervaloMs <= limiteLacunaMs)) {
            if (episodioAcimaAlertaMs > maiorEpisodioAcimaAlertaMs) maiorEpisodioAcimaAlertaMs = episodioAcimaAlertaMs;
            episodioAcimaAlertaMs = 0;
            continue;
        }

        tempoTotalMonitoradoMs += intervaloMs;
        if (faixaAtual) faixas[faixaAtual].tempoMs += intervaloMs;
        if (alertaDisponivel && atual.valor >= alerta) episodioAcimaAlertaMs += intervaloMs;
        else {
            if (episodioAcimaAlertaMs > maiorEpisodioAcimaAlertaMs) maiorEpisodioAcimaAlertaMs = episodioAcimaAlertaMs;
            episodioAcimaAlertaMs = 0;
        }
    }
    if (episodioAcimaAlertaMs > maiorEpisodioAcimaAlertaMs) maiorEpisodioAcimaAlertaMs = episodioAcimaAlertaMs;

    if (tempoTotalMonitoradoMs > 0) {
        Object.keys(faixas).forEach(function (chave) {
            if (chave === "critica" && !criticoDisponivel) return;
            faixas[chave].percentual = faixas[chave].tempoMs / tempoTotalMonitoradoMs * 100;
        });
    }

    return {
        capturasValidas: capturas.length,
        tempoTotalMonitoradoMs: tempoTotalMonitoradoMs,
        limiteLacunaMs: limiteLacunaMs,
        limiteAlertaDisponivel: alertaDisponivel,
        limiteCriticoDisponivel: criticoDisponivel,
        faixas: faixas,
        maiorEpisodioAcimaAlertaMs: maiorEpisodioAcimaAlertaMs
    };
}

function calcularRegressao(pontos) {
    var indisponivel = { a: null, b: null, r2: null, extremos: { menorX: null, maiorX: null }, pontos: [] };
    var validos = pontos.map(function (ponto) {
        return { x: Number(ponto.processos_ativos), y: Number(ponto.uso_memoria) };
    }).filter(function (ponto) { return Number.isFinite(ponto.x) && Number.isFinite(ponto.y); });

    if (validos.length < 2) return indisponivel;

    var mediaX = validos.reduce(function (total, ponto) { return total + ponto.x; }, 0) / validos.length;
    var mediaY = validos.reduce(function (total, ponto) { return total + ponto.y; }, 0) / validos.length;
    var somaXX = 0;
    var somaXY = 0;
    validos.forEach(function (ponto) {
        somaXX += (ponto.x - mediaX) ** 2;
        somaXY += (ponto.x - mediaX) * (ponto.y - mediaY);
    });

    if (somaXX === 0) return indisponivel;

    var a = somaXY / somaXX;
    var b = mediaY - a * mediaX;
    var somaYY = 0;
    var somaErros = 0;
    validos.forEach(function (ponto) {
        somaYY += (ponto.y - mediaY) ** 2;
        somaErros += (ponto.y - (a * ponto.x + b)) ** 2;
    });

    var menorX = Math.min.apply(null, validos.map(function (ponto) { return ponto.x; }));
    var maiorX = Math.max.apply(null, validos.map(function (ponto) { return ponto.x; }));
    var extremos = {
        menorX: { x: menorX, y: a * menorX + b },
        maiorX: { x: maiorX, y: a * maiorX + b }
    };

    return {
        a: a,
        b: b,
        r2: somaYY === 0 ? null : Math.max(0, Math.min(1, 1 - somaErros / somaYY)),
        extremos: extremos,
        pontos: [extremos.menorX, extremos.maiorX]
    };
}

function numeroValido(valor) {
    if (valor === null || valor === undefined || valor === "") return null;
    var numero = Number(valor);
    return Number.isFinite(numero) ? numero : null;
}

function arredondar(valor) {
    return Math.round((valor + Number.EPSILON) * 100) / 100;
}

function formatarNumeroPt(valor) {
    return Number(valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

function obterCapacidadeComercial(ramGb) {
    if (!Number.isFinite(ramGb) || ramGb < 1 || ramGb > 40) return null;
    return capacidadesAws.reduce(function (maisProxima, capacidade) {
        return Math.abs(capacidade - ramGb) < Math.abs(maisProxima - ramGb) ? capacidade : maisProxima;
    }, capacidadesAws[0]);
}

function calcularCenariosCapacidade(ramGb, p95, alerta, capacidadeAtual, capacidadeRecomendada, servidorEmAlerta, cotacaoDolar) {
    var dadosValidos = Number.isFinite(ramGb) && ramGb > 0
        && Number.isFinite(p95) && p95 >= 0 && p95 <= 100
        && Number.isFinite(alerta) && alerta > 0 && alerta <= 100;
    var consumoEfetivoGbBruto = dadosValidos ? ramGb * p95 / 100 : null;
    var consumoEfetivoGb = consumoEfetivoGbBruto === null ? null : arredondar(consumoEfetivoGbBruto);
    var pisoIdeal = dadosValidos ? Math.floor((alerta / 2) / 10) * 10 : null;
    var inicioAtencao = dadosValidos ? Math.max(0, alerta - 15) : null;
    var custoAtual = capacidadeAtual === null ? null
        : arredondar(precosAwsMensaisUsd[capacidadeAtual] * cotacaoDolar.valor);

    return {
        consumoEfetivoGb: consumoEfetivoGb,
        limiteAlertaPercentual: dadosValidos ? alerta : null,
        pisoIdealPercentual: pisoIdeal,
        inicioAtencaoPercentual: inicioAtencao,
        capacidadeAtualGb: capacidadeAtual,
        capacidadeRecomendadaGb: capacidadeRecomendada,
        usoProjetadoAtualPercentual: dadosValidos && capacidadeAtual !== null
            ? consumoEfetivoGbBruto / capacidadeAtual * 100
            : null,
        cotacaoUsdBrl: cotacaoDolar.valor,
        dataCotacao: cotacaoDolar.dataHora,
        origemCotacao: cotacaoDolar.origem,
        cotacaoFallback: cotacaoDolar.fallback,
        linhas: capacidadesAws.map(function (capacidade) {
            var custoMensalUsd = precosAwsMensaisUsd[capacidade];
            var custoMensal = arredondar(custoMensalUsd * cotacaoDolar.valor);
            var usoProjetado = dadosValidos ? consumoEfetivoGbBruto / capacidade * 100 : null;
            var margemPercentual = dadosValidos ? alerta - usoProjetado : null;
            var margemGb = dadosValidos ? capacidade * alerta / 100 - consumoEfetivoGbBruto : null;
            var codigoStatus;
            if (!dadosValidos) codigoStatus = "indisponivel";
            else if (usoProjetado > 100) codigoStatus = "subdimensionado";
            else if (usoProjetado >= alerta) codigoStatus = "risco";
            else if ((capacidade === capacidadeAtual && servidorEmAlerta) || usoProjetado >= inicioAtencao) codigoStatus = "atencao";
            else if (usoProjetado >= pisoIdeal) codigoStatus = "ideal";
            else codigoStatus = "ocioso";
            if (capacidade === capacidadeRecomendada && capacidade > capacidadeAtual
                && usoProjetado !== null && usoProjetado < 65
                && (usoProjetado < pisoIdeal || usoProjetado < inicioAtencao)) codigoStatus = "ideal";
            var rotuloStatus = {
                subdimensionado: "Subdimensionado",
                risco: "Risco",
                atencao: "No limite / Atenção",
                ideal: "Ideal / Seguro",
                ocioso: "Superdimensionado / Ocioso",
                indisponivel: "Dados indisponíveis"
            }[codigoStatus];
            var diferencaMensal = custoAtual === null ? null : arredondar(custoMensal - custoAtual);

            return {
                capacidadeGb: capacidade,
                custoMensalUsd: custoMensalUsd,
                custoMensal: custoMensal,
                usoProjetadoPercentual: usoProjetado,
                margemPercentual: margemPercentual,
                margemGb: margemGb,
                status: codigoStatus,
                statusLabel: rotuloStatus,
                planoAtual: capacidade === capacidadeAtual,
                planoRecomendado: capacidade === capacidadeRecomendada && codigoStatus === "ideal",
                diferencaMensal: diferencaMensal
            };
        })
    };
}

function calcularIndicadores(metricas, limiteAlerta, regressao, cotacaoDolar) {
    cotacaoDolar = cotacaoDolar || {
        valor: cotacaoPadraoUsdBrl,
        dataHora: null,
        origem: "Taxa padrão de contingência",
        fallback: true
    };
    var ramGb = numeroValido(metricas.ramTotalGb);
    var p95 = numeroValido(metricas.p95);
    var alerta = numeroValido(limiteAlerta);
    var processosAtuais = numeroValido(metricas.processosAtivos);
    var usoAtual = numeroValido(metricas.usoAtual);
    var p95Valido = p95 !== null && p95 >= 0 && p95 <= 100;
    var ramValida = ramGb !== null && ramGb > 0;
    var alertaValido = alerta !== null && alerta >= 0 && alerta <= 100;
    var capacidadeComercial = ramValida ? obterCapacidadeComercial(ramGb) : null;
    var custoAtualUsd = capacidadeComercial === null ? null : precosAwsMensaisUsd[capacidadeComercial];
    var custoAtual = custoAtualUsd === null ? null : arredondar(custoAtualUsd * cotacaoDolar.valor);
    var folgaPercentual = p95Valido ? 100 - p95 : null;
    var ramOciosaGb = p95Valido && ramValida ? arredondar(ramGb * folgaPercentual / 100) : null;
    var desperdicio = 0;
    var motivoDesperdicio;

    if (!p95Valido || !ramValida) {
        motivoDesperdicio = "Ainda não há dados válidos de P95 e capacidade para estimar o desperdício.";
    } else if (!alertaValido) {
        motivoDesperdicio = "Configure o limite de alerta de Memória para validar a estimativa.";
    } else if (p95 > alerta) {
        motivoDesperdicio = "O P95 está acima do limite de alerta; o desperdício estimado foi zerado.";
    } else if (folgaPercentual < 20) {
        motivoDesperdicio = "A folga pelo P95 é inferior a 20%; o desperdício estimado foi zerado.";
    } else if (custoAtual === null) {
        motivoDesperdicio = "Não há instância comercial equivalente na referência de preços para esta capacidade.";
    } else {
        desperdicio = arredondar(custoAtual * folgaPercentual / 100);
        motivoDesperdicio = "Estimativa proporcional baseada na folga observada pelo P95.";
    }

    var descricaoCusto = capacidadeComercial === null
        ? "Sem correspondência na referência de instâncias comerciais."
        : `Cálculo pela instância comercial equivalente de ${numeroValido(capacidadeComercial)} GB.`;
    var notaFinanceira = `${descricaoCusto} Estimativa proporcional, não representa uma cobrança efetiva da AWS.`;

    var inclinacao = regressao ? numeroValido(regressao.a) : null;
    var intercepto = regressao ? numeroValido(regressao.b) : null;
    var r2 = regressao ? numeroValido(regressao.r2) : null;
    var regressaoValida = inclinacao !== null && intercepto !== null;
    var mbPorProcessoBruto = regressaoValida && inclinacao > 0 && ramValida
        ? (inclinacao / 100) * ramGb * 1024
        : null;
    var mbPorProcesso = mbPorProcessoBruto === null ? null : arredondar(mbPorProcessoBruto);
    var custoPorProcesso = mbPorProcessoBruto !== null && custoAtual !== null
        ? arredondar((mbPorProcessoBruto / (ramGb * 1024)) * custoAtual)
        : null;
    var mensagemCustoProcesso = mbPorProcesso === null
        ? "Não foi possível estimar o consumo por processo com a regressão disponível."
        : (custoPorProcesso === null
            ? "Consumo estimado pela regressão; custo indisponível sem preço comercial correspondente."
            : "Estimativa estatística baseada na relação histórica; não é uma medição individual do processo.");

    var margemProcessos = null;
    var mensagemMargem = "Não foi possível calcular a margem de processos com os dados disponíveis.";
    if (regressaoValida && inclinacao > 0 && processosAtuais !== null && alertaValido) {
        if (usoAtual !== null && usoAtual >= alerta) {
            margemProcessos = 0;
            mensagemMargem = "O uso atual atingiu ou ultrapassou o limite de alerta; não há margem positiva estimada.";
        } else {
            var margemCalculada = (alerta - usoAtual) / inclinacao;
            if (margemCalculada > 0) {
                margemProcessos = Math.floor(margemCalculada);
                mensagemMargem = margemProcessos > 0
                    ? `Estimativa até o limite de alerta de ${numeroValido(alerta)}%; não é uma garantia de capacidade operacional.`
                    : "A margem calculada é inferior a um processo adicional.";
                if (margemProcessos === 0) mensagemMargem = "A margem calculada é inferior a um processo adicional.";
            } else {
                margemProcessos = 0;
                mensagemMargem = "A margem calculada é inferior a um processo adicional.";
            }
        }
    }

    var classificacaoR2 = "indisponível";
    var descricaoR2 = "Não há dados suficientes para interpretar a previsibilidade do consumo.";
    if (r2 !== null) {
        if (r2 >= 0.8) {
            classificacaoR2 = "forte";
            descricaoR2 = "O consumo histórico acompanha de forma consistente a variação de processos. R² descreve o ajuste linear passado; não garante consumo futuro nem causalidade.";
        } else if (r2 >= 0.5) {
            classificacaoR2 = "moderada";
            descricaoR2 = "Há uma relação moderada entre processos e consumo histórico de RAM. R² não garante consumo futuro nem causalidade.";
        } else {
            classificacaoR2 = "fraca";
            descricaoR2 = "A quantidade de processos explica pouco da variação histórica do consumo de RAM. R² não garante consumo futuro nem causalidade.";
        }
    }

    var contextoRegressao = !regressaoValida
        ? "A regressão linear está indisponível; a recomendação considera o P95, a capacidade e o limite de alerta."
        : (inclinacao <= 0
            ? `A regressão não indica aumento positivo de uso por processo (inclinação ${formatarNumeroPt(inclinacao)}% por processo).`
            : (r2 === null
                ? `A inclinação observada é ${formatarNumeroPt(inclinacao)}% por processo; a previsibilidade não pôde ser classificada.`
                : `A inclinação observada é ${formatarNumeroPt(inclinacao)}% por processo, com relação ${classificacaoR2} (R² ${formatarNumeroPt(r2)}).`));

    var recomendacao = {
        classificacao: "insuficiente",
        titulo: "Dados insuficientes",
        descricao: "Ainda faltam dados históricos válidos, capacidade ou limite de alerta para recomendar um redimensionamento.",
        capacidadeRecomendadaGb: null,
        economiaMensal: null
    };

    if (p95Valido && alertaValido && p95 >= alerta) {
        recomendacao = {
            classificacao: "proximo-limite",
            titulo: "Servidor próximo do limite",
            descricao: `O P95 de ${formatarNumeroPt(p95)}% atingiu ou ultrapassou o limite de alerta de ${formatarNumeroPt(alerta)}%. Avalie o aumento da capacidade para recuperar margem de segurança. ${contextoRegressao}`,
            capacidadeRecomendadaGb: null,
            economiaMensal: null
        };
    } else if (p95Valido && alertaValido && ramValida && folgaPercentual >= 20) {
        var demandaEstimadaGb = ramGb * p95 / 100;
        var capacidadeNecessaria = demandaEstimadaGb / 0.8;
        var pisoIdealPercentual = Math.floor((alerta / 2) / 10) * 10;
        var inicioAtencaoPercentual = Math.max(0, alerta - 15);
        var capacidadeSugerida = capacidadesAws.find(function (capacidade) {
            if (capacidadeComercial === null || capacidade >= capacidadeComercial) return false;
            if (capacidade < capacidadeNecessaria) return false;
            var p95Projetado = capacidade === 0 ? Infinity : demandaEstimadaGb / capacidade * 100;
            return p95Projetado >= pisoIdealPercentual && p95Projetado < inicioAtencaoPercentual;
        }) || null;
        var economia = capacidadeSugerida !== null && custoAtual !== null
            ? arredondar(custoAtual - arredondar(precosAwsMensaisUsd[capacidadeSugerida] * cotacaoDolar.valor))
            : null;
        var textoReducao = capacidadeSugerida === null
            ? `A folga é de pelo menos 20%, mas não há uma configuração menor na faixa ideal de ${formatarNumeroPt(pisoIdealPercentual)}% a menos de ${formatarNumeroPt(inicioAtencaoPercentual)}% que preserve a demanda estimada, 20% de margem e o limite de alerta. Mantenha a capacidade atual.`
            : `A folga pelo P95 é ${formatarNumeroPt(folgaPercentual)}%. A configuração de ${formatarNumeroPt(capacidadeSugerida)} GB atende à demanda estimada com ao menos 20% de margem e permanece abaixo do limite de alerta.`;
        recomendacao = {
            classificacao: "superdimensionado",
            titulo: "Servidor possivelmente superdimensionado",
            descricao: `${textoReducao} ${contextoRegressao}`,
            capacidadeRecomendadaGb: capacidadeSugerida,
            economiaMensal: economia
        };
    } else if (p95Valido && alertaValido && ramValida) {
        recomendacao = {
            classificacao: "equilibrado",
            titulo: "Servidor equilibrado",
            descricao: `A capacidade atual apresenta ${formatarNumeroPt(folgaPercentual)}% de folga pelo P95, abaixo do limite de alerta de ${formatarNumeroPt(alerta)}%. Não há necessidade evidente de redimensionamento. ${contextoRegressao}`,
            capacidadeRecomendadaGb: null,
            economiaMensal: null
        };
    }

    var estadoAtualEmRisco = p95Valido && p95 >= 65
        && alertaValido && p95 >= Math.max(0, alerta - 15);
    var capacidadeIdealSuperior = estadoAtualEmRisco && ramValida && capacidadeComercial !== null
        ? capacidadesAws.find(function (capacidade) {
            if (capacidade <= capacidadeComercial) return false;
            var usoProjetado = ramGb * p95 / capacidade;
            var pisoIdeal = Math.floor((alerta / 2) / 10) * 10;
            var inicioAtencao = Math.max(0, alerta - 15);
            return usoProjetado >= pisoIdeal && usoProjetado < inicioAtencao;
        }) || null
        : null;
    if (estadoAtualEmRisco && capacidadeIdealSuperior === null && ramValida && p95Valido) {
        var capacidadeUpgrade = capacidadesAws.find(function (capacidade) {
            return capacidadeComercial !== null && capacidade > capacidadeComercial
                && ramGb * p95 / capacidade < 65;
        }) || null;
        if (capacidadeUpgrade !== null) {
            recomendacao = {
                classificacao: "proximo-limite",
                titulo: "Servidor próximo do limite",
                descricao: `A capacidade atual está em situação de risco, com P95 de ${formatarNumeroPt(p95)}%. A opção de ${formatarNumeroPt(capacidadeUpgrade)} GB recupera margem operacional, embora o uso projetado fique abaixo da faixa ideal. ${contextoRegressao}`,
                capacidadeRecomendadaGb: capacidadeUpgrade,
                economiaMensal: null
            };
        }
    }

    if (recomendacao.classificacao === "superdimensionado" && recomendacao.capacidadeRecomendadaGb !== null && recomendacao.economiaMensal === null) {
        recomendacao.descricao += " Não foi possível calcular a economia porque a capacidade atual não tem um preço correspondente na referência.";
    }

    var cenariosCapacidade = calcularCenariosCapacidade(
        ramGb,
        p95Valido ? p95 : null,
        alertaValido ? alerta : null,
        capacidadeComercial,
        recomendacao.capacidadeRecomendadaGb,
        recomendacao.classificacao === "proximo-limite",
        cotacaoDolar
    );

    return {
        financeiro: {
            capacidadeComercialGb: capacidadeComercial,
            custoMensalUsd: custoAtualUsd,
            custoMensalAtual: custoAtual,
            cotacaoUsdBrl: cotacaoDolar.valor,
            dataCotacao: cotacaoDolar.dataHora,
            origemCotacao: cotacaoDolar.origem,
            cotacaoFallback: cotacaoDolar.fallback,
            cenariosCapacidade: cenariosCapacidade,
            desperdicioMensal: desperdicio,
            ramOciosaGb: ramOciosaGb,
            motivoDesperdicio: motivoDesperdicio,
            nota: notaFinanceira
        },
        analise: {
            capacidadeOciosa: {
                percentual: folgaPercentual,
                gb: ramOciosaGb,
                descricao: "Folga histórica calculada pelo P95; não representa memória livre em tempo real."
            },
            custoPorProcesso: {
                mb: mbPorProcesso,
                custoMensal: custoPorProcesso,
                descricao: mensagemCustoProcesso
            },
            margemProcessos: {
                quantidade: margemProcessos,
                descricao: mensagemMargem
            },
            previsibilidade: {
                r2: r2,
                classificacao: classificacaoR2,
                descricao: descricaoR2
            },
            recomendacao: recomendacao
        }
    };
}

function respostaVazia(maquinas, periodo, versaoCaptura, cotacaoDolar) {
    var indicadores = calcularIndicadores({}, null, calcularRegressao([]), cotacaoDolar);
    return {
        maquinas: maquinas,
        maquinaSelecionada: null,
        versaoCaptura: versaoCaptura,
        versaoConfiguracao: "",
        periodo: { chave: periodo.chave, inicio: periodo.inicio, fim: periodo.fim },
        pontos: [],
        metricas: { usoAtual: null, processosAtivos: null, ramTotalGb: null, p95: null, dataHoraAtual: null },
        distribuicaoTempo: calcularDistribuicaoTempo([], null),
        limiteAlerta: null,
        limiteCritico: null,
        regressao: calcularRegressao([]),
        financeiro: indicadores.financeiro,
        analise: indicadores.analise
    };
}

function carregarEficiencia(empresaId, maquinaId, periodo, versaoCaptura, limitesConhecidos, cotacaoDolar, res) {
    return monitoramentoModel.listarMaquinas(empresaId).then(function (maquinas) {
        if (!maquinas.length) {
            var versaoVazia = versaoCaptura == null ? memoriaModel.versaoCaptura() : Promise.resolve(versaoCaptura);
            return Promise.all([versaoVazia, cotacaoDolar]).then(function (resultados) {
                return res.json(respostaVazia(maquinas, periodo, resultados[0], resultados[1]));
            });
        }

        if (maquinaId && !maquinas.some(function (maquina) { return Number(maquina.id) === maquinaId; })) {
            return res.status(404).json({ mensagem: "Máquina não encontrada para a empresa informada." });
        }

        maquinaId = maquinaId || Number(maquinas[0].id);
        return Promise.all([
            memoriaModel.serieEficiencia(empresaId, maquinaId, periodo.inicio),
            memoriaModel.usoMemoriaPeriodo(empresaId, maquinaId, periodo.inicio),
            monitoramentoModel.seriePorComponente(empresaId, maquinaId, "Memória", periodo.inicio),
            memoriaModel.ramTotal(empresaId, maquinaId),
            limitesConhecidos ? Promise.resolve(limitesConhecidos) : memoriaModel.limitesMemoria(empresaId, maquinaId),
            versaoCaptura == null ? memoriaModel.versaoCaptura() : Promise.resolve(versaoCaptura),
            cotacaoDolar
        ]).then(function (resultados) {
            var pontos = resultados[0];
            var atualPromise = pontos.length
                ? Promise.resolve(pontos[pontos.length - 1])
                : memoriaModel.capturaAtual(empresaId, maquinaId);

            return atualPromise.then(function (atual) {
                var ramTotal = resultados[3];
                var limites = resultados[4];
                var cotacaoAtual = resultados[6];
                var capturasMemoria = normalizarCapturasMemoria(resultados[2], periodo.inicio, periodo.fim, resultados[1]);
                var distribuicaoTempo = calcularDistribuicaoTempo(capturasMemoria, limites);
                var limiteAlerta = limites.alerta;
                var regressao = calcularRegressao(pontos);
                var metricas = {
                    usoAtual: atual ? Number(atual.uso_memoria) : null,
                    processosAtivos: atual ? Number(atual.processos_ativos) : null,
                    ramTotalGb: ramTotal ? Number(ramTotal.valor) : null,
                    p95: calcularPercentil95(resultados[1]),
                    dataHoraAtual: atual ? atual.data_hora : null
                };
                var indicadores = calcularIndicadores(metricas, limiteAlerta, regressao, cotacaoAtual);
                res.json({
                    maquinas: maquinas,
                    maquinaSelecionada: maquinaId,
                    versaoCaptura: resultados[5],
                    versaoConfiguracao: versaoFinanceira(limites, cotacaoAtual),
                    periodo: { chave: periodo.chave, inicio: periodo.inicio, fim: periodo.fim },
                    pontos: pontos,
                    metricas: metricas,
                    distribuicaoTempo: distribuicaoTempo,
                    limiteAlerta: limiteAlerta,
                    limiteCritico: limites.critico,
                    regressao: regressao,
                    financeiro: indicadores.financeiro,
                    analise: indicadores.analise
                });
            });
        });
    });
}

function eficiencia(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaSolicitada = req.query.maquinaId;
    var maquinaId = maquinaSolicitada ? Number(maquinaSolicitada) : null;
    var periodo = obterJanela(req.query.periodo);
    var versaoSolicitada = req.query.versao;
    var versaoValida = versaoSolicitada !== undefined && /^\d+$/.test(String(versaoSolicitada));
    var versaoConfiguracaoSolicitada = req.query.versaoConfiguracao;

    if (!idValido(empresaId) || (maquinaSolicitada && !idValido(maquinaSolicitada))) {
        return res.status(400).json({ mensagem: "Identificador inválido." });
    }

    var cotacaoDolar = obterCotacaoDolar();
    var atualizacaoCondicional = maquinaId && versaoValida
        ? Promise.all([
            memoriaModel.mudancasDesde(empresaId, maquinaId, Number(versaoSolicitada)),
            memoriaModel.limitesMemoria(empresaId, maquinaId),
            cotacaoDolar
        ]).then(function (resultadoCondicional) {
            var estado = resultadoCondicional[0];
            var limites = resultadoCondicional[1];
            var cotacao = resultadoCondicional[2];
            if (!estado.maquinaDisponivel) {
                return res.status(404).json({ maquinaIndisponivel: true, mensagem: "Máquina não encontrada para a empresa informada." });
            }
            var configuracaoMudou = versaoConfiguracaoSolicitada !== undefined
                && String(versaoConfiguracaoSolicitada) !== versaoFinanceira(limites, cotacao);
            if (!estado.houveAlteracao && !configuracaoMudou) {
                return res.json({
                    semAlteracao: true,
                    versaoCaptura: estado.versaoCaptura,
                    versaoConfiguracao: versaoFinanceira(limites, cotacao)
                });
            }
            return carregarEficiencia(empresaId, maquinaId, periodo, estado.versaoCaptura, limites, cotacao, res);
        })
        : carregarEficiencia(empresaId, maquinaId, periodo, null, null, cotacaoDolar, res);

    atualizacaoCondicional.catch(function (erro) {
        console.log(erro);
        res.status(500).json({ mensagem: "Não foi possível consultar o histórico de memória." });
    });
}

module.exports = { eficiencia, calcularIndicadores, calcularPercentil95, calcularRegressao, obterCotacaoDolar, obterCapacidadeComercial };
