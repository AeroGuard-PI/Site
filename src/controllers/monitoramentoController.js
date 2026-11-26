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

function obterJanelaPeriodo(periodo) {
    var horas = { "1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720 }[periodo] || 24;
    var dataFinal = new Date();
    var dataInicial = new Date(dataFinal.getTime() - horas * 60 * 60 * 1000);
    var dataAnterior = new Date(dataInicial.getTime() - horas * 60 * 60 * 1000);
    return { dataInicial: dataInicial, dataFinal: dataFinal, dataAnterior: dataAnterior };
}

function dashboard(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = req.query.maquinaId ? Number(req.query.maquinaId) : null;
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
        monitoramentoModel.seriePorComponente(empresaId, null, "CPU", dataInicial),
        monitoramentoModel.seriePorComponente(empresaId, null, "Memória", dataInicial),
        monitoramentoModel.seriePorComponente(empresaId, null, "Disco", dataInicial)
    ]).then(function (resultados) {
        res.json({ maximos: resultados[0], cpu: resultados[1], memoria: resultados[2], disco: resultados[3] });
    }).catch(function (erro) {
        console.log(erro);
        res.status(500).json({ mensagem: "Não foi possível consultar o histórico." });
    });
}

function analiseCpu(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = req.query.maquinaId ? Number(req.query.maquinaId) : null;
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
    var atualizadoEm = null;

    linhas.forEach(function (linha) {
        var estado = linha.estado || "CALIBRANDO";
        var item = {
            componente: linha.componente,
            uso_atual: linha.uso_atual !== null && linha.uso_atual !== undefined ? Number(linha.uso_atual) : null,
            taxa_hora: linha.taxa_hora !== null && linha.taxa_hora !== undefined ? Number(linha.taxa_hora) : null,
            limite_alerta: linha.limite_alerta !== null && linha.limite_alerta !== undefined ? Number(linha.limite_alerta) : 80,
            minutos_restantes: linha.minutos_restantes !== null && linha.minutos_restantes !== undefined ? Number(linha.minutos_restantes) : null,
            estado: estado,
            diagnostico: linha.diagnostico || "Aguardando cálculo do worker preditivo"
        };
        recursos[linha.componente] = item;
        if (linha.atualizado_em && (!atualizadoEm || new Date(linha.atualizado_em) > new Date(atualizadoEm))) {
            atualizadoEm = linha.atualizado_em;
        }
        if ((PRIORIDADE_ESTADO[estado] ?? 9) < (PRIORIDADE_ESTADO[piorEstado] ?? 9)) {
            piorEstado = estado;
            recursoPrincipal = item;
        } else if (estado === piorEstado && item.minutos_restantes !== null) {
            if (!recursoPrincipal || recursoPrincipal.minutos_restantes === null || item.minutos_restantes < recursoPrincipal.minutos_restantes) {
                recursoPrincipal = item;
            }
        }
        if (item.minutos_restantes !== null && (menorPrazo === null || item.minutos_restantes < menorPrazo)) {
            menorPrazo = item.minutos_restantes;
        }
    });

    var principal = recursoPrincipal || recursos["Memória"] || recursos["CPU"] || recursos["Disco"];
    return {
        id: id,
        hostname: hostname,
        so: so,
        estado: piorEstado,
        minutos_restantes: menorPrazo,
        componente_principal: principal ? principal.componente : null,
        diagnostico_principal: principal ? principal.diagnostico : "Sem dados preditivos disponíveis",
        atualizado_em: atualizadoEm,
        recursos: recursos
    };
}

function gerarProjecao2h(recursos, ultimoMinuto) {
    var base = ultimoMinuto
        ? new Date(String(ultimoMinuto).replace(" ", "T").replace(/Z$/, "") + "Z")
        : new Date();
    var projecoes = { CPU: [], "Memória": [], Disco: [] };
    ["CPU", "Memória", "Disco"].forEach(function (nome) {
        var recurso = recursos[nome];
        if (!recurso || recurso.uso_atual === null || recurso.taxa_hora === null || recurso.estado === "CALIBRANDO" || recurso.estado === "SEM_SINAL") {
            return;
        }
        for (var passo = 0; passo <= 12; passo++) {
            var minutos = passo * 10;
            var instante = new Date(base.getTime() + minutos * 60000);
            var valor = Math.max(0, Math.min(100, Number((recurso.uso_atual + (recurso.taxa_hora * minutos) / 60).toFixed(2))));
            projecoes[nome].push({
                minuto: instante.toISOString().slice(0, 16).replace("T", " ") + ":00",
                valor: valor
            });
        }
    });
    return projecoes;
}

function preditiva(req, res) {
    var empresaId = Number(req.params.empresaId);
    var maquinaId = req.query.maquinaId ? Number(req.query.maquinaId) : null;
    if (!empresaValida(empresaId) || !idMaquinaValido(req.query.maquinaId)) {
        return res.status(400).json({ mensagem: "Identificador inválido." });
    }

    monitoramentoModel.previsoesPorEmpresa(empresaId).then(function (linhas) {
        var agrupado = {};
        linhas.forEach(function (linha) {
            if (!agrupado[linha.maquina_id]) {
                agrupado[linha.maquina_id] = { id: linha.maquina_id, hostname: linha.hostname, so: linha.so, linhas: [] };
            }
            agrupado[linha.maquina_id].linhas.push(linha);
        });

        var ranking = Object.values(agrupado).map(function (grupo) {
            return resumirMaquina(grupo.id, grupo.hostname, grupo.so, grupo.linhas);
        }).sort(function (a, b) {
            var diffEstado = (PRIORIDADE_ESTADO[a.estado] ?? 9) - (PRIORIDADE_ESTADO[b.estado] ?? 9);
            if (diffEstado !== 0) return diffEstado;
            var prazoA = a.minutos_restantes === null ? Number.MAX_SAFE_INTEGER : a.minutos_restantes;
            var prazoB = b.minutos_restantes === null ? Number.MAX_SAFE_INTEGER : b.minutos_restantes;
            if (prazoA !== prazoB) return prazoA - prazoB;
            return a.hostname.localeCompare(b.hostname);
        });

        var kpis = { monitorados: ranking.length, riscoAlto: 0, atencao: 0, saudavel: 0, semSinal: 0 };
        ranking.forEach(function (item) {
            if (item.estado === "RISCO_ALTO") kpis.riscoAlto += 1;
            else if (item.estado === "ATENCAO") kpis.atencao += 1;
            else if (item.estado === "SEM_SINAL") kpis.semSinal += 1;
            else if (item.estado === "SAUDAVEL") kpis.saudavel += 1;
        });

        var selecionada = (maquinaId && ranking.find(function (m) { return Number(m.id) === maquinaId; })) || ranking[0] || null;
        if (!selecionada) {
            return res.json({ kpis: kpis, ranking: [], selecionada: null, series: { CPU: [], "Memória": [], Disco: [] }, projecoes: { CPU: [], "Memória": [], Disco: [] } });
        }

        return monitoramentoModel.serieMinutoPorMaquina(empresaId, selecionada.id, 3).then(function (pontos) {
            var series = { CPU: [], "Memória": [], Disco: [] };
            var ultimoMinuto = null;
            pontos.forEach(function (ponto) {
                if (series[ponto.componente]) {
                    series[ponto.componente].push({ minuto: ponto.minuto, valor: Number(ponto.valor) });
                    ultimoMinuto = ponto.minuto;
                }
            });
            res.json({
                kpis: kpis,
                ranking: ranking,
                selecionada: selecionada,
                series: series,
                projecoes: gerarProjecao2h(selecionada.recursos, ultimoMinuto)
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
        var canal = (configs[0] && configs[0].canal) ? configs[0].canal : "#alertas-criticos";
        var detalhes = ["Memória", "CPU", "Disco"].map(function (nome) {
            var r = resumo.recursos[nome];
            if (!r) return null;
            var uso = r.uso_atual !== null ? r.uso_atual.toFixed(1) + "%" : "—";
            var taxa = r.taxa_hora !== null ? (r.taxa_hora >= 0 ? "+" : "") + r.taxa_hora.toFixed(1) + "%/h" : "—";
            return "• *" + nome + ":* " + uso + " (" + taxa + ") — " + r.diagnostico;
        }).filter(Boolean).join("\n");

        var texto = "*[AeroGuard · Alerta Preditivo]*\n"
            + "*Servidor:* " + resumo.hostname + "\n"
            + "*Estado:* " + resumo.estado + "\n"
            + "*Diagnóstico principal:* " + resumo.diagnostico_principal + "\n"
            + detalhes;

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

module.exports = { dashboard, visaoGeral, analiseCpu, preditiva, acionarSlackPreditiva, gerarProjecao2h };
