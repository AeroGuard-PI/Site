const pdf = require('../services/reportPdfService');
const slack = require('../services/slackReportService');
const report = require('../services/memoriaReportService');

let ocupado = false;

async function gerar(req, res, enviarSlack) {
    const solicitadoEm = new Date();
    if (enviarSlack) res.set('Cache-Control', 'no-store');
    if (ocupado) return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
    ocupado = true;
    try {
        const maquina = { id: Number(req.maquinaAutorizada.id), hostname: req.maquinaAutorizada.hostname };
        const empresaId = Number(req.usuarioAutenticado.empresaId);
        const destino = enviarSlack ? await slack.resolverDestino(empresaId) : null;
        const payload = await report.montar({ usuario: req.usuarioAutenticado, maquina, query: req.query, solicitadoEm });
        const buffer = await pdf.generateReportPdf(payload);
        if (enviarSlack) {
            await slack.enviar({ empresaId, canal: destino, pdf: buffer, filename: 'relatorio-memoria-ram.pdf', title: 'Relatório de Eficiência de Memória RAM — AeroGuard' });
            console.info('Relatório Memória Slack:', { resultado: 'sucesso', empresaId, usuarioId: Number(req.usuarioAutenticado.id), maquinaId: maquina.id });
            return res.status(200).json({ mensagem: 'Relatório enviado pelo Slack.' });
        }
        return res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="relatorio-memoria-ram.pdf"', 'Cache-Control': 'no-store' }).send(buffer);
    } catch (error) {
        if (enviarSlack && error.slackReportError) {
            console.warn('Falha no relatório Memória Slack:', { codigo: error.code, empresaId: Number(req.usuarioAutenticado.empresaId), usuarioId: Number(req.usuarioAutenticado.id), maquinaId: Number(req.maquinaAutorizada.id) });
            if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
            return res.status(error.status || 502).json({ mensagem: error.message, codigo: error.code });
        }
        if (error.status) return res.status(error.status).json({ mensagem: error.message });
        if (error.code === 'REPORT_BUSY') return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
        console.error('Falha na geração do relatório de memória:', error);
        return res.status(500).json({ mensagem: 'Não foi possível gerar o relatório de memória.' });
    } finally { ocupado = false; }
}

function pdfRelatorio(req, res) { return gerar(req, res, false); }
function slackRelatorio(req, res) { return gerar(req, res, true); }

module.exports = { pdf: pdfRelatorio, slack: slackRelatorio };
