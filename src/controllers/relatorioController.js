const monitoramento = require('../models/monitoramentoModel');
const usuarios = require('../models/usuarioModel');
const pdf = require('../services/reportPdfService');
const cpuReport = require('../services/cpuReportService');
const slack = require('../services/slackReportService');
let ocupado = false;

function auditoria(req, resultado, codigo) {
    const { id, empresaId } = req.usuarioAutenticado;
    console.info('Relatório CPU Slack:', { resultado, codigo, empresaId, usuarioId: id, maquinaId: Number(req.maquinaAutorizada.id) });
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
module.exports = { cpu, cpuSlack };
