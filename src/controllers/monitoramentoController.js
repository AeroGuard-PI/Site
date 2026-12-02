var monitoramentoModel = require("../models/monitoramentoModel");
var empresaModel = require("../models/empresaModel");

var PRIORIDADE_ESTADO = {
    RISCO_ALTO: 0,
    ATENCAO: 1,
    CALIBRANDO: 2,
    SEM_SINAL: 3,
    SAUDAVEL: 4
};

function empresaValida(empresaId) {
    return Number.isInteger(Number(empresaId)) && Number(empresaId) > 0;
}

function obterPeriodo(periodo) {
    var horas = { "1h": 1, "6h": 6, "24h": 24, "7d": 168 }[periodo] || 6;
    return new Date(Date.now() - horas * 60 * 60 * 1000);
}

function idMaquinaValido(valor) {
    return valor === undefined || valor === "" || (Number.isInteger(Number(valor)) && Number(valor) > 0);
}

function converterIdMaquina(valor) {
    if (valor) {
        return Number(valor);
    }
    return null;
}

function converterNumeroOuPadrao(valor, padrao) {
    if (valor === null || valor === undefined || valor === "") {
        return padrao;
    }
    var numero = Number(valor);
    if (Number.isNaN(numero)) {
        return padrao;
    }
    return numero;
}

function obterPrioridadeEstado(estado) {
    if (PRIORIDADE_ESTADO[estado] !== undefined) {
        return PRIORIDADE_ESTADO[estado];
    }
    return 9;
}

function obterJanelaPeriodo(periodo) {
    var horas = { "1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720 }[periodo] || 24;
    var dataFinal = new Date();
    var dataInicial = new Date(dataFinal.getTime() - horas * 60 * 60 * 1000);
    var dataAnterior = new Date(dataInicial.getTime() - horas * 60 * 60 * 1000);
    return { dataInicial: dataInicial, dataFinal: dataFinal, dataAnterior: dataAnterior };
}

function dashboard(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = converterIdMaquina(req.query.maquinaId);
    if (!empresaValida(empresaId) || !idMaquinaValido(req.query.maquinaId)) return res.status(400).json({ mensagem: "Identificador inválido." });
    var dataInicial = obterPeriodo(req.query.periodo);
    monitoramentoModel.listarMaquinas(empresaId).then(function (maquinas) {
        var maquinaSelecionada = maquinaId || (maquinas[0] && maquinas[0].id);
        return Promise.all([
        monitoramentoModel.ultimasMetricas(empresaId, maquinaId),
        monitoramentoModel.seriePorComponente(empresaId, maquinaId, "CPU", dataInicial),
        monitoramentoModel.seriePorComponente(empresaId, maquinaId, "Memória", dataInicial),
        monitoramentoModel.seriePorComponente(empresaId, maquinaSelecionada, "Disco", dataInicial, 1),
        monitoramentoModel.disponibilidadePorEmpresa(empresaId),
        monitoramentoModel.alertasRecentes(empresaId)
        ]).then(function (resultados) {
        res.json({ maquinas: maquinas, maquinaSelecionada: maquinaSelecionada || null, metricas: resultados[0], cpu: resultados[1], memoria: resultados[2], disco: resultados[3], disponibilidade: resultados[4], alertas: resultados[5] });
        });
    }).catch(function (erro) {
        console.log(erro);
        res.status(500).json({ mensagem: "Não foi possível consultar o monitoramento." });
    });
}

function visaoGeral(req, res) {
    var empresaId = Number(req.params.empresaId);
    if (!empresaValida(empresaId)) return res.status(400).json({ mensagem: "Empresa inválida." });
    var dataInicial = obterPeriodo(req.query.periodo || "7d");
    Promise.all([
        monitoramentoModel.maximosHistoricos(empresaId),
        monitoramentoModel.seriePorComponente(empresaId, null, "CPU", dataInicial, 500),
        monitoramentoModel.seriePorComponente(empresaId, null, "Memória", dataInicial, 500),
        monitoramentoModel.seriePorComponente(empresaId, null, "Disco", dataInicial, 500)
    ]).then(function (resultados) {
        res.json({ maximos: resultados[0], cpu: resultados[1], memoria: resultados[2], disco: resultados[3] });
    }).catch(function (erro) {
        console.log(erro);
        res.status(500).json({ mensagem: "Não foi possível consultar o histórico." });
    });
}

function analiseCpu(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = converterIdMaquina(req.query.maquinaId);
    if (!empresaValida(empresaId) || !idMaquinaValido(req.query.maquinaId)) {
        return res.status(400).json({ mensagem: "Identificador inválido." });
    }

    var janela = obterJanelaPeriodo(req.query.periodo);
    monitoramentoModel.listarMaquinas(empresaId).then(function (maquinas) {
        return Promise.all([
            monitoramentoModel.serieCpu(empresaId, maquinaId, janela.dataInicial, janela.dataFinal),
            monitoramentoModel.serieCpu(empresaId, maquinaId, janela.dataAnterior, janela.dataInicial),
            monitoramentoModel.limitesCpu(empresaId, maquinaId),
            monitoramentoModel.alertasCpu(empresaId, maquinaId, janela.dataInicial, janela.dataFinal)
        ]).then(function (resultados) {
            res.json({
                maquinas: maquinas,
                serie: resultados[0],
                serieAnterior: resultados[1],
                limites: resultados[2],
                alertas: resultados[3],
                periodo: { inicio: janela.dataInicial, fim: janela.dataFinal }
            });
        });
    }).catch(function (erro) {
        console.log(erro);
        res.status(500).json({ mensagem: "Não foi possível consultar a análise de CPU." });
    });
}

function resumirMaquina(id, hostname, so, linhas) {
    var recursos = {};
    var piorEstado = "SAUDAVEL";
    var menorPrazo = null;
    var recursoPrincipal = null;

    linhas.forEach(function (linha) {
        var estado = linha.estado || "CALIBRANDO";
        var usoAtual = converterNumeroOuPadrao(linha.uso_atual, null);
        var limiteAlerta = converterNumeroOuPadrao(linha.limite_alerta, 80);
        var margemLimite = null;
        if (usoAtual !== null) {
            margemLimite = Number((limiteAlerta - usoAtual).toFixed(1));
        }

        var item = {
            componente: linha.componente,
            uso_atual: usoAtual,
            taxa_hora: converterNumeroOuPadrao(linha.taxa_hora, null),
            limite_alerta: limiteAlerta,
            margem_limite: margemLimite,
            minutos_restantes: converterNumeroOuPadrao(linha.minutos_restantes, null),
            estado: estado,
            diagnostico: linha.diagnostico || "Aguardando cálculo do worker preditivo"
        };
        recursos[linha.componente] = item;

        if (obterPrioridadeEstado(estado) < obterPrioridadeEstado(piorEstado)) {
            piorEstado = estado;
            recursoPrincipal = item;
        } else if (estado === piorEstado) {
            if (!recursoPrincipal) {
                recursoPrincipal = item;
            } else if (item.minutos_restantes !== null) {
                if (recursoPrincipal.minutos_restantes === null || item.minutos_restantes < recursoPrincipal.minutos_restantes) {
                    recursoPrincipal = item;
                } else if (item.minutos_restantes === recursoPrincipal.minutos_restantes && item.margem_limite !== null) {
                    if (recursoPrincipal.margem_limite === null || item.margem_limite < recursoPrincipal.margem_limite) {
                        recursoPrincipal = item;
                    }
                }
            } else if (recursoPrincipal.minutos_restantes === null && item.margem_limite !== null) {
                if (recursoPrincipal.margem_limite === null || item.margem_limite < recursoPrincipal.margem_limite) {
                    recursoPrincipal = item;
                }
            }
        }

        if ((estado === "RISCO_ALTO" || estado === "ATENCAO") && item.minutos_restantes !== null) {
            if (menorPrazo === null || item.minutos_restantes < menorPrazo) {
                menorPrazo = item.minutos_restantes;
            }
        }
    });

    var principal = recursoPrincipal || recursos["Memória"] || recursos["CPU"] || recursos["Disco"];
    var componentePrincipal = null;
    var diagnosticoPrincipal = "Sem dados preditivos disponíveis";
    if (principal) {
        componentePrincipal = principal.componente;
        diagnosticoPrincipal = principal.diagnostico;
    }

    return {
        id: id,
        hostname: hostname,
        so: so,
        estado: piorEstado,
        minutos_restantes: menorPrazo,
        componente_principal: componentePrincipal,
        diagnostico_principal: diagnosticoPrincipal,
        exposicao_24h: { minutos_em_risco: 0, alertas_24h: 0, pico_24h: null },
        recursos: recursos
    };
}

function gerarProjecao2h(recursos, ultimoMinutoPorComponente) {
    var componentes = ["CPU", "Memória", "Disco"];
    var projecoes = { CPU: [], "Memória": [], Disco: [] };

    // Gera 120 passos de 1 minuto para manter a mesma escala temporal do histórico de 3 horas.
    for (var i = 0; i < componentes.length; i++) {
        var nome = componentes[i];
        var recurso = recursos[nome];
        if (!recurso || recurso.uso_atual === null || recurso.taxa_hora === null || recurso.estado === "CALIBRANDO" || recurso.estado === "SEM_SINAL") {
            continue;
        }

        var ultimoMinuto = null;
        if (typeof ultimoMinutoPorComponente === "string") {
            ultimoMinuto = ultimoMinutoPorComponente;
        } else if (ultimoMinutoPorComponente) {
            ultimoMinuto = ultimoMinutoPorComponente[nome];
        }
        if (!ultimoMinuto) {
            continue;
        }

        // Adiciona Z apenas para somar minutos em UTC sem deslocar o horário local vindo do MySQL.
        var base = new Date(String(ultimoMinuto).replace(" ", "T").replace(/Z$/, "") + "Z");
        if (Number.isNaN(base.getTime())) {
            continue;
        }

        // Queda pós-pico mantém projeção horizontal no nível atual para não extrapolar até 0%.
        var taxaProjetada = recurso.taxa_hora;
        if (taxaProjetada < 0) {
            taxaProjetada = 0;
        }

        for (var minutos = 0; minutos <= 120; minutos++) {
            var instante = new Date(base.getTime() + minutos * 60000);
            var valorProjetado = recurso.uso_atual + (taxaProjetada * minutos) / 60;
            var valorLimitado = Math.max(0, Math.min(100, Number(valorProjetado.toFixed(2))));
            projecoes[nome].push({
                minuto: instante.toISOString().slice(0, 16).replace("T", " ") + ":00",
                valor: valorLimitado
            });
        }
    }

    return projecoes;
}

function obterMenorMargem(maquina) {
    var recursos = maquina && maquina.recursos;
    if (!recursos) {
        return Number.MAX_SAFE_INTEGER;
    }
    var componentes = ["Memória", "CPU", "Disco"];
    var menor = Number.MAX_SAFE_INTEGER;
    for (var i = 0; i < componentes.length; i++) {
        var recurso = recursos[componentes[i]];
        if (recurso && recurso.margem_limite !== null && recurso.margem_limite !== undefined) {
            var valorMargem = Number(recurso.margem_limite);
            if (!Number.isNaN(valorMargem) && valorMargem < menor) {
                menor = valorMargem;
            }
        }
    }
    return menor;
}

function obterMaiorUso(maquina) {
    var recursos = maquina && maquina.recursos;
    if (!recursos) {
        return -1;
    }
    if (maquina.componente_principal && recursos[maquina.componente_principal]) {
        var principal = recursos[maquina.componente_principal];
        if (principal.uso_atual !== null && principal.uso_atual !== undefined) {
            return Number(principal.uso_atual);
        }
    }
    var componentes = ["Memória", "CPU", "Disco"];
    var maior = -1;
    for (var i = 0; i < componentes.length; i++) {
        var recurso = recursos[componentes[i]];
        if (recurso && recurso.uso_atual !== null && recurso.uso_atual !== undefined) {
            var valor = Number(recurso.uso_atual);
            if (valor > maior) {
                maior = valor;
            }
        }
    }
    return maior;
}

function obterMinutosExposicao(maquina) {
    if (maquina && maquina.exposicao_24h && maquina.exposicao_24h.minutos_em_risco) {
        return Number(maquina.exposicao_24h.minutos_em_risco) || 0;
    }
    return 0;
}

function obterGrupoRanking(maquina) {
    var estado = maquina.estado;
    var prazo = maquina.minutos_restantes;
    if (estado === "RISCO_ALTO") {
        if (prazo !== null && prazo !== undefined && Number(prazo) > 0) {
            return 0;
        }
        return 2;
    }
    if (estado === "ATENCAO") {
        if (prazo !== null && prazo !== undefined && Number(prazo) > 0) {
            return 1;
        }
        return 3;
    }
    if (estado === "SEM_SINAL") {
        return 4;
    }
    if (estado === "SAUDAVEL") {
        return 5;
    }
    return 6;
}

function compararMaquinasNoRanking(maquinaA, maquinaB) {
    var grupoA = obterGrupoRanking(maquinaA);
    var grupoB = obterGrupoRanking(maquinaB);
    if (grupoA !== grupoB) {
        return grupoA - grupoB;
    }

    if (grupoA === 0 || grupoA === 1) {
        var prazoDiff = Number(maquinaA.minutos_restantes) - Number(maquinaB.minutos_restantes);
        if (prazoDiff !== 0) {
            return prazoDiff;
        }
    } else if (grupoA === 2 || grupoA === 3) {
        var usoDiff = obterMaiorUso(maquinaB) - obterMaiorUso(maquinaA);
        if (usoDiff !== 0) {
            return usoDiff;
        }
        var expDiff = obterMinutosExposicao(maquinaB) - obterMinutosExposicao(maquinaA);
        if (expDiff !== 0) {
            return expDiff;
        }
    } else if (grupoA === 4) {
        var expSemDiff = obterMinutosExposicao(maquinaB) - obterMinutosExposicao(maquinaA);
        if (expSemDiff !== 0) {
            return expSemDiff;
        }
    } else if (grupoA === 5) {
        var margemDiff = obterMenorMargem(maquinaA) - obterMenorMargem(maquinaB);
        if (margemDiff !== 0) {
            return margemDiff;
        }
    }

    return String(maquinaA.hostname || "").localeCompare(String(maquinaB.hostname || ""));
}

function formatarTaxaParaSlack(taxaHora) {
    if (taxaHora === null || taxaHora === undefined) {
        return "-";
    }
    var valorTaxa = Number(taxaHora);
    if (Math.abs(valorTaxa) < 0.05) {
        return "0.0%/h";
    }
    var sinal = "";
    if (valorTaxa > 0) {
        sinal = "+";
    }
    return sinal + valorTaxa.toFixed(1) + "%/h";
}

function montarMensagemSlack(resumo) {
    var componentes = ["Memória", "CPU", "Disco"];
    var linhasDetalhes = [];

    for (var i = 0; i < componentes.length; i++) {
        var nome = componentes[i];
        var recurso = resumo.recursos[nome];
        if (!recurso) {
            continue;
        }

        var textoUso = "-";
        if (recurso.uso_atual !== null) {
            textoUso = recurso.uso_atual.toFixed(1) + "%";
        }
        var textoTaxa = formatarTaxaParaSlack(recurso.taxa_hora);
        linhasDetalhes.push("• *" + nome + ":* " + textoUso + " (" + textoTaxa + "): " + recurso.diagnostico);
    }

    return "*[AeroGuard] Alerta Preditivo*\n"
        + "*Servidor:* " + resumo.hostname + "\n"
        + "*Estado:* " + resumo.estado + "\n"
        + "*Diagnóstico principal:* " + resumo.diagnostico_principal + "\n"
        + linhasDetalhes.join("\n");
}

function montarExposicao24h(entrada) {
    var registro = entrada;
    if (Array.isArray(entrada)) {
        registro = entrada[0];
    }
    if (!registro) {
        return { minutos_em_risco: 0, alertas_24h: 0, pico_24h: null };
    }
    var minutos = Math.round(converterNumeroOuPadrao(registro.minutos_em_risco, 0));
    var alertas = Math.round(converterNumeroOuPadrao(registro.alertas_24h, 0));
    if (minutos < 0) {
        minutos = 0;
    }
    if (alertas < 0) {
        alertas = 0;
    }

    var pico = null;
    var picoNumero = converterNumeroOuPadrao(registro.pico_24h, null);
    if (picoNumero !== null && picoNumero >= 0) {
        pico = Number(picoNumero.toFixed(1));
    }

    return {
        minutos_em_risco: minutos,
        alertas_24h: alertas,
        pico_24h: pico
    };
}

function enriquecerFrota(ranking, exposicoesLinhas) {
    var mapaExposicao = {};
    var linhasExpo = exposicoesLinhas || [];
    for (var i = 0; i < linhasExpo.length; i++) {
        var rowExpo = linhasExpo[i];
        mapaExposicao[Number(rowExpo.maquina_id)] = montarExposicao24h(rowExpo);
    }

    for (var k = 0; k < ranking.length; k++) {
        var maquina = ranking[k];
        if (mapaExposicao[Number(maquina.id)]) {
            maquina.exposicao_24h = mapaExposicao[Number(maquina.id)];
        } else {
            maquina.exposicao_24h = montarExposicao24h(null);
        }
    }
    return ranking;
}

function preditiva(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = converterIdMaquina(req.query.maquinaId);
    if (!empresaValida(empresaId) || !idMaquinaValido(req.query.maquinaId)) {
        return res.status(400).json({ mensagem: "Identificador inválido." });
    }

    Promise.all([
        monitoramentoModel.previsoesPorEmpresa(empresaId),
        monitoramentoModel.exposicaoRisco24hEmpresa(empresaId)
    ]).then(function (lote) {
        var linhas = lote[0];
        var exposicoesLinhas = lote[1];

        var agrupado = {};
        linhas.forEach(function (linha) {
            if (!agrupado[linha.maquina_id]) {
                agrupado[linha.maquina_id] = { id: linha.maquina_id, hostname: linha.hostname, so: linha.so, linhas: [] };
            }
            agrupado[linha.maquina_id].linhas.push(linha);
        });

        var ranking = Object.values(agrupado).map(function (grupo) {
            return resumirMaquina(grupo.id, grupo.hostname, grupo.so, grupo.linhas);
        });
        enriquecerFrota(ranking, exposicoesLinhas);
        ranking.sort(compararMaquinasNoRanking);

        var selecionada = (maquinaId && ranking.find(function (maquina) { return Number(maquina.id) === maquinaId; })) || ranking[0] || null;
        if (!selecionada) {
            return res.json({
                ranking: [],
                selecionada: null,
                series: { CPU: [], "Memória": [], Disco: [] },
                projecoes: { CPU: [], "Memória": [], Disco: [] }
            });
        }

        return monitoramentoModel.serieMinutoPorMaquina(empresaId, selecionada.id, 3).then(function (pontos) {
            var series = { CPU: [], "Memória": [], Disco: [] };
            var ultimoMinutoPorComponente = { CPU: null, "Memória": null, Disco: null };
            pontos.forEach(function (ponto) {
                if (series[ponto.componente]) {
                    series[ponto.componente].push({ minuto: ponto.minuto, valor: Number(ponto.valor) });
                    ultimoMinutoPorComponente[ponto.componente] = ponto.minuto;
                }
            });
            res.json({
                ranking: ranking,
                selecionada: selecionada,
                series: series,
                projecoes: gerarProjecao2h(selecionada.recursos, ultimoMinutoPorComponente)
            });
        });
    }).catch(function (erro) {
        console.log(erro);
        res.status(500).json({ mensagem: "Não foi possível consultar os insights preditivos." });
    });
}

function acionarSlackPreditiva(req, res) {
    var empresaId = Number(req.body && req.body.empresaId);
    var maquinaId = Number(req.body && req.body.maquinaId);
    if (!empresaValida(empresaId) || !Number.isInteger(maquinaId) || maquinaId <= 0) {
        return res.status(400).json({ mensagem: "Identificador de empresa ou máquina inválido." });
    }

    var token = (process.env.SLACK_BOT_TOKEN || "").trim();
    if (!token) {
        return res.status(503).json({
            mensagem: "Token do Slack não configurado no servidor. Defina SLACK_BOT_TOKEN no .env."
        });
    }

    Promise.all([
        empresaModel.buscarConfigSlack(empresaId),
        monitoramentoModel.previsoesPorEmpresa(empresaId)
    ]).then(function (resultados) {
        var configs = resultados[0];
        var linhas = resultados[1].filter(function (linha) { return Number(linha.maquina_id) === maquinaId; });
        if (!linhas.length) {
            return res.status(404).json({ mensagem: "Máquina não encontrada para esta empresa." });
        }

        var resumo = resumirMaquina(maquinaId, linhas[0].hostname, linhas[0].so, linhas);
        var canal = "#alertas-criticos";
        if (configs[0] && configs[0].canal) {
            canal = configs[0].canal;
        }
        var texto = montarMensagemSlack(resumo);

        return fetch("https://slack.com/api/chat.postMessage", {
            method: "POST",
            headers: {
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ channel: canal, text: texto })
        }).then(function (respostaSlack) {
            return respostaSlack.json().then(function (dadosSlack) {
                if (!respostaSlack.ok || !dadosSlack.ok) {
                    return res.status(502).json({
                        mensagem: "Falha ao enviar alerta para o Slack: " + (dadosSlack.error || respostaSlack.status)
                    });
                }
                return res.json({ mensagem: "Equipe acionada no canal " + canal + ".", canal: canal });
            });
        });
    }).catch(function (erro) {
        console.log(erro);
        res.status(500).json({ mensagem: "Erro ao acionar equipe no Slack." });
    });
}

function analiseDisco(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = Number(req.query.maquinaId);
    var periodo = req.query.periodo || "24h";
    var horas = { "24h": 24, "7d": 168, "30d": 720 }[periodo];
    if (!empresaValida(empresaId) || !idMaquinaValido(req.query.maquinaId) || !maquinaId || !horas) {
        return res.status(400).json({ mensagem: "Selecione uma máquina e um período válidos." });
    }
    var dataInicial = new Date(Date.now() - horas * 60 * 60 * 1000);
    monitoramentoModel.listarMaquinas(empresaId).then(function (maquinas) {
        if (!maquinas.some(function (maquina) { return Number(maquina.id) === maquinaId; })) {
            return res.status(404).json({ mensagem: "Máquina não encontrada para esta empresa." });
        }
        return Promise.all([
            monitoramentoModel.resumoDisco(empresaId, maquinaId),
            monitoramentoModel.taxaTransferenciaDisco(empresaId, maquinaId),
            monitoramentoModel.serieDisco(empresaId, maquinaId, dataInicial),
            monitoramentoModel.pastasDisco(empresaId, maquinaId),
            monitoramentoModel.alertasDisco(empresaId, maquinaId, dataInicial)
        ]).then(function (resultados) {
            res.json({ maquinas: maquinas, maquinaSelecionada: maquinaId, periodo: periodo, resumo: resultados[0], transferencias: resultados[1], serie: resultados[2], pastas: resultados[3], alertas: resultados[4] });
        });
    }).catch(function (erro) {
        console.error(erro);
        res.status(500).json({ mensagem: "Não foi possível consultar os dados de disco." });
    });
}

function valorSlack(valor) {
    return String(valor == null || valor === "" ? "—" : valor)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

async function enviarRelatorioDiscoSlack(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = Number(req.body.maquinaId);
    if (!empresaValida(empresaId) || !idMaquinaValido(req.body.maquinaId) || !maquinaId) {
        return res.status(400).json({ mensagem: "Selecione uma máquina válida." });
    }
    var token = (process.env.SLACK_BOT_TOKEN || "").trim();
    if (!token) return res.status(503).json({ mensagem: "A integração Slack não está configurada no servidor." });

    try {
        var resultados = await Promise.all([
            monitoramentoModel.listarMaquinas(empresaId),
            empresaModel.buscarConfigSlack(empresaId)
        ]);
        var maquina = resultados[0].find(function (item) { return Number(item.id) === maquinaId; });
        if (!maquina) return res.status(404).json({ mensagem: "Máquina não encontrada para esta empresa." });

        var configuracaoSlack = resultados[1][0] || { ativo: 1, canal: "#alertas-criticos" };
        if (!Number(configuracaoSlack.ativo)) {
            return res.status(409).json({ mensagem: "As notificações Slack estão desativadas para esta empresa." });
        }

        var dataInicial = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        var dados = await Promise.all([
            monitoramentoModel.resumoDisco(empresaId, maquinaId),
            monitoramentoModel.serieDisco(empresaId, maquinaId, dataInicial),
            monitoramentoModel.pastasDisco(empresaId, maquinaId),
            monitoramentoModel.limitesDisco(empresaId, maquinaId)
        ]);
        var resumo = dados[0];
        var serie = dados[1];
        var pastas = dados[2];
        var limites = dados[3][0];
        if (!limites || limites.limiteAlerta == null || limites.limiteCritico == null) {
            return res.status(409).json({ mensagem: "Configure os limites de alerta e crítico do disco antes de enviar o relatório." });
        }
        var usoAtual = serie[serie.length - 1];
        if (!usoAtual) return res.status(409).json({ mensagem: "Não há captura recente de uso do disco para enviar." });

        var valorUso = Number(usoAtual.valor);
        var status = valorUso >= Number(limites.limiteCritico)
            ? "CRÍTICO"
            : valorUso >= Number(limites.limiteAlerta) ? "ALERTA" : "NORMAL";
        var livre = resumo.find(function (item) { return item.tipo === "Disco Livre"; });
        var cache = resumo.find(function (item) { return item.tipo === "Cache"; });
        var pasta = pastas[0];
        var dataCaptura = new Date(usoAtual.data_hora).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
        var mensagem = [
            "*Relatório individual de disco — " + valorSlack(maquina.hostname) + "*",
            "Status: *" + status + "*",
            "Uso atual: *" + valorUso.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "%*",
            "Limites definidos: alerta " + Number(limites.limiteAlerta) + "% · crítico " + Number(limites.limiteCritico) + "%",
            "Espaço livre: " + (livre ? Number(livre.valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " " + valorSlack(livre.unidade) : "sem captura"),
            "Cache: " + (cache ? Number(cache.valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " " + valorSlack(cache.unidade) : "sem captura"),
            "Pasta mais ocupada: " + (pasta ? valorSlack(pasta.descricao) + " (" + Number(pasta.valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " " + valorSlack(pasta.unidade) + ")" : "sem captura"),
            "Captura de uso: " + dataCaptura
        ].join("\n");

        var respostaSlack = await fetch("https://slack.com/api/chat.postMessage", {
            method: "POST",
            headers: {
                Authorization: "Bearer " + token,
                "Content-Type": "application/json; charset=utf-8"
            },
            body: JSON.stringify({ channel: configuracaoSlack.canal, text: mensagem })
        });
        var retornoSlack = await respostaSlack.json();
        if (!respostaSlack.ok || !retornoSlack.ok) {
            console.error("Falha ao enviar relatório Slack:", retornoSlack.error || respostaSlack.status);
            return res.status(502).json({ mensagem: "O Slack não aceitou o relatório. Confira o canal e as permissões do bot." });
        }
        return res.status(200).json({ mensagem: "Relatório enviado para " + configuracaoSlack.canal + "." });
    } catch (erro) {
        console.error("Falha ao preparar relatório de disco para Slack:", erro);
        return res.status(500).json({ mensagem: "Não foi possível enviar o relatório de disco." });
    }
}

module.exports = { dashboard, visaoGeral, analiseCpu, preditiva, acionarSlackPreditiva, gerarProjecao2h, montarExposicao24h, resumirMaquina, compararMaquinasNoRanking, enriquecerFrota, analiseDisco, enviarRelatorioDiscoSlack };
