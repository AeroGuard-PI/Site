const monitoramento = require('../models/monitoramentoModel');
const monitoramentoController = require('./monitoramentoController');
const usuarios = require('../models/usuarioModel');
const pdf = require('../services/reportPdfService');
const cpuReport = require('../services/cpuReportService');
const preditivaReport = require('../services/preditivaReportService');
const diskReport = require('../services/diskReportService');
const slack = require('../services/slackReportService');
let ocupado = false;

function auditoria(req, resultado, codigo, tipo = 'CPU') {
    const { id, empresaId } = req.usuarioAutenticado;
    console.info(`Relatório ${tipo} Slack:`, { resultado, codigo, empresaId, usuarioId: id, maquinaId: Number(req.maquinaAutorizada.id) });
}

// Compartilha filtros, autorização, consulta, payload e geração entre download e Slack.
async function gerarCpu(req, res, enviarSlack) {
    let filtros, archivedCaptureIds;
    if (enviarSlack) res.set('Cache-Control', 'no-store');
    try { filtros = cpuReport.filtros(req.query); if (req.method === 'POST') archivedCaptureIds = cpuReport.validarArquivamento(req.body); }
    catch (error) { return res.status(400).json({ mensagem: error.message }); }
    // Limite global antes das consultas: no máximo um relatório/buffer em trânsito por processo.
    if (ocupado) return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
    ocupado = true;
    try {
        const { id, empresaId } = req.usuarioAutenticado;
        const maquina = { id: Number(req.maquinaAutorizada.id), hostname: req.maquinaAutorizada.hostname };
        const [emissor] = await usuarios.identificarEmissor(id, empresaId);
        if (!emissor) return res.status(403).json({ mensagem: 'Emissor não autorizado.' });
        let canal;
        if (enviarSlack) {
            canal = await slack.resolverDestino(empresaId);
        }
        const [serie, anterior, limites] = await Promise.all([
            monitoramento.serieCpu(empresaId, maquina.id, filtros.inicio, filtros.fim),
            monitoramento.serieCpu(empresaId, maquina.id, filtros.anteriorInicio, filtros.inicio),
            monitoramento.limitesCpu(empresaId, maquina.id)
        ]);
        const payload = cpuReport.montar({ ...filtros, archivedCaptureIds, maquina, serie, anterior, limites: cpuReport.limites(limites), company: { id: Number(emissor.empresaId), name: emissor.empresaNome }, issuedBy: { id: Number(emissor.id), name: emissor.nome } });
        const buffer = await pdf.generateReportPdf(payload);
        if (enviarSlack) {
            await slack.enviar({ empresaId, canal, pdf: buffer, filename: 'relatorio-cpu.pdf', title: 'Relatório de CPU — AeroGuard' });
            auditoria(req, 'sucesso', 'SLACK_SENT');
            return res.status(200).json({ mensagem: 'Relatório enviado pelo Slack.' });
        }
        return res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="relatorio-cpu.pdf"', 'Cache-Control': 'no-store' }).send(buffer);
    } catch (error) {
        if (enviarSlack) {
            auditoria(req, 'falha', error?.slackReportError ? error.code : 'REPORT_FAILED');
            if (error?.slackReportError) {
                if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
                return res.status(error.status).json({ mensagem: error.message, codigo: error.code });
            }
        }
        if (error?.code === 'REPORT_BUSY') return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
        if (error?.code === 'REPORT_TOO_MANY_EPISODES') return res.status(422).json({ mensagem: error.message });
        if (!enviarSlack) console.error('Falha na geração do relatório CPU:', error);
        return res.status(500).json({ mensagem: 'Não foi possível gerar o relatório.' });
    } finally { ocupado = false; }
}
function cpu(req, res) { return gerarCpu(req, res, false); }
function cpuSlack(req, res) { return gerarCpu(req, res, true); }

async function gerarPreditiva(req, res, enviarSlack) {
    let filtros;
    if (enviarSlack) res.set('Cache-Control', 'no-store');
    try { filtros = preditivaReport.filtros(req.query, req.method === 'POST' ? req.body : {}); }
    catch (error) { return res.status(400).json({ mensagem: error.message }); }
    if (ocupado) return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
    ocupado = true;
    try {
        const { id, empresaId } = req.usuarioAutenticado;
        const maquina = { id: Number(req.maquinaAutorizada.id), hostname: req.maquinaAutorizada.hostname };
        const [emissor] = await usuarios.identificarEmissor(id, empresaId);
        if (!emissor) return res.status(403).json({ mensagem: 'Emissor não autorizado.' });
        let canal;
        if (enviarSlack) {
            canal = await slack.resolverDestino(empresaId);
        }
        const [linhas, exposicoes, pontos] = await Promise.all([
            monitoramento.previsoesPorEmpresa(empresaId),
            monitoramento.exposicaoRisco24hEmpresa(empresaId),
            monitoramento.serieMinutoPorMaquina(empresaId, maquina.id, 3)
        ]);
        const agrupado = {};
        (linhas || []).forEach(linha => {
            if (!agrupado[linha.maquina_id]) agrupado[linha.maquina_id] = { id: linha.maquina_id, hostname: linha.hostname, so: linha.so, linhas: [] };
            agrupado[linha.maquina_id].linhas.push(linha);
        });
        const ranking = Object.values(agrupado).map(g => monitoramentoController.resumirMaquina(g.id, g.hostname, g.so, g.linhas));
        monitoramentoController.enriquecerFrota(ranking, exposicoes || []);
        ranking.sort(monitoramentoController.compararMaquinasNoRanking);
        const selecionada = ranking.find(m => Number(m.id) === maquina.id) || null;
        const series = { CPU: [], 'Memória': [], Disco: [] };
        const ultimoMinuto = { CPU: null, 'Memória': null, Disco: null };
        (pontos || []).forEach(p => {
            if (series[p.componente]) {
                series[p.componente].push({ minuto: p.minuto, valor: Number(p.valor) });
                ultimoMinuto[p.componente] = p.minuto;
            }
        });
        const projecoes = selecionada ? monitoramentoController.gerarProjecao2h(selecionada.recursos, ultimoMinuto) : { CPU: [], 'Memória': [], Disco: [] };
        const payload = preditivaReport.montar({
            ...filtros, maquina, selecionada, ranking, series, projecoes,
            company: { id: Number(emissor.empresaId), name: emissor.empresaNome },
            issuedBy: { id: Number(emissor.id), name: emissor.nome }
        });
        const buffer = await pdf.generateReportPdf(payload);
        if (enviarSlack) {
            await slack.enviar({ empresaId, canal, pdf: buffer, filename: 'relatorio-preditiva.pdf', title: 'Relatório de Análise Preditiva — AeroGuard' });
            auditoria(req, 'sucesso', 'SLACK_SENT', 'Preditiva');
            return res.status(200).json({ mensagem: 'Relatório enviado pelo Slack.' });
        }
        return res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="relatorio-preditiva.pdf"', 'Cache-Control': 'no-store' }).send(buffer);
    } catch (error) {
        if (enviarSlack) {
            auditoria(req, 'falha', error?.slackReportError ? error.code : 'REPORT_FAILED', 'Preditiva');
            if (error?.slackReportError) {
                if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
                return res.status(error.status).json({ mensagem: error.message, codigo: error.code });
            }
        }
        if (error?.code === 'REPORT_BUSY') return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
        if (!enviarSlack) console.error('Falha na geração do relatório Preditiva:', error);
        return res.status(500).json({ mensagem: 'Não foi possível gerar o relatório.' });
    } finally { ocupado = false; }
}
function preditiva(req, res) { return gerarPreditiva(req, res, false); }
function preditivaSlack(req, res) { return gerarPreditiva(req, res, true); }

async function gerarDisco(req, res, enviarSlack) {
    let fim = req.query.referencia ? new Date(req.query.referencia) : new Date();
    if (!Number.isFinite(fim.getTime()) || fim.getTime() > Date.now() + 5 * 60 * 1000) {
        return res.status(400).json({ mensagem: 'A referência do relatório é inválida.' });
    }
    if (enviarSlack) res.set('Cache-Control', 'no-store');
    if (ocupado) return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
    ocupado = true;
    try {
        const { id, empresaId } = req.usuarioAutenticado;
        const maquina = { id: Number(req.maquinaAutorizada.id), hostname: req.maquinaAutorizada.hostname };
        const inicio = new Date(fim.getTime() - 30 * 24 * 60 * 60 * 1000);
        const [emissor] = await usuarios.identificarEmissor(id, empresaId);
        if (!emissor) return res.status(403).json({ mensagem: 'Emissor não autorizado.' });
        const canal = enviarSlack ? await slack.resolverDestino(empresaId) : null;
        const [resumo, transferencias, serie, pastas] = await Promise.all([
            monitoramento.resumoDisco(empresaId, maquina.id),
            monitoramento.taxaTransferenciaDisco(empresaId, maquina.id),
            monitoramento.serieDisco(empresaId, maquina.id, inicio, fim),
            monitoramento.pastasDisco(empresaId, maquina.id)
        ]);
        const payload = diskReport.montar({
            empresa: { id: Number(emissor.empresaId), name: emissor.empresaNome },
            emissor: { id: Number(emissor.id), name: emissor.nome },
            maquina, resumo, transferencias, serie, pastas, inicio, fim
        });
        const buffer = await pdf.generateReportPdf(payload);
        if (enviarSlack) {
            await slack.enviar({ empresaId, canal, pdf: buffer, filename: 'relatorio-disco.pdf', title: 'Relatório de Disco — AeroGuard' });
            auditoria(req, 'sucesso', 'SLACK_SENT', 'Disco');
            return res.status(200).json({ mensagem: 'Relatório enviado pelo Slack.' });
        }
        return res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="relatorio-disco.pdf"', 'Cache-Control': 'no-store' }).send(buffer);
    } catch (error) {
        if (enviarSlack) {
            auditoria(req, 'falha', error?.slackReportError ? error.code : 'REPORT_FAILED', 'Disco');
            if (error?.slackReportError) {
                if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
                return res.status(error.status).json({ mensagem: error.message, codigo: error.code });
            }
        }
        if (error?.code === 'REPORT_BUSY') return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
        console.error('Falha na geração do relatório de disco:', error);
        return res.status(500).json({ mensagem: 'Não foi possível gerar o relatório de disco.' });
    } finally { ocupado = false; }
}
function disco(req, res) { return gerarDisco(req, res, false); }
function discoSlack(req, res) { return gerarDisco(req, res, true); }

module.exports = { cpu, cpuSlack, preditiva, preditivaSlack, disco, discoSlack };
