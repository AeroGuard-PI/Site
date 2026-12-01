const monitoramento = require('./redeController');
const usuarios = require('../models/usuarioModel');
const pdf = require('../services/reportPdfService');
const redeReport = require('../services/redeReportService');
const slack = require('../services/slackReportService');
let ocupado = false;

function exigirEmpresa(req, res, next) {
    if (Number(req.params.empresaId) !== Number(req.usuarioAutenticado.empresaId)) {
        return res.status(403).json({ mensagem: 'Empresa não autorizada.' });
    }
    next();
}

function auditoria(req, resultado, codigo, maquinaId) {
    const { id, empresaId } = req.usuarioAutenticado;
    console.info('Relatório de rede Slack:', { resultado, codigo, empresaId, usuarioId: id, maquinaId });
}

async function gerarRede(req, res, enviarSlack) {
    res.set('Cache-Control', 'no-store');
    if (ocupado) return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
    ocupado = true;
    let maquinaId;
    try {
        const { id, empresaId } = req.usuarioAutenticado;
        const canal = enviarSlack ? await slack.resolverDestino(empresaId) : null;
        const [dados, emissores] = await Promise.all([
            monitoramento.consultarRede(empresaId, req.query), usuarios.identificarEmissor(id, empresaId)
        ]);
        if (!emissores.length) return res.status(403).json({ mensagem: 'Emissor não autorizado.' });
        if (!dados.selecao.interface) return res.status(422).json({ mensagem: 'Selecione uma máquina com interface registrada.' });
        maquinaId = dados.selecao.maquinaId;
        const emissor = emissores[0];
        const payload = redeReport.montar(dados, {
            company: { id: Number(emissor.empresaId), name: emissor.empresaNome },
            issuedBy: { id: Number(emissor.id), name: emissor.nome }
        });
        const buffer = await pdf.generateReportPdf(payload);
        if (enviarSlack) {
            await slack.enviar({ empresaId, canal, pdf: buffer,
                filename: 'relatorio-rede.pdf', title: 'Relatório de rede — AeroGuard' });
            auditoria(req, 'sucesso', 'SLACK_SENT', maquinaId);
            return res.status(200).json({ mensagem: 'Relatório enviado pelo Slack.' });
        }
        return res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="AeroGuard-Relatorio-Rede.pdf"' }).send(buffer);
    } catch (error) {
        if (enviarSlack) {
            auditoria(req, 'falha', error.slackReportError ? error.code : 'REPORT_FAILED', maquinaId);
            if (error.slackReportError) {
                if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
                return res.status(error.status).json({ mensagem: error.message, codigo: error.code });
            }
        }
        if (error.code === 'REPORT_BUSY') return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
        if (error.code === 'REPORT_TOO_MANY_POINTS') return res.status(422).json({ mensagem: error.message });
        return res.status(error.status || 500).json({ mensagem: error.status ? error.message : 'Não foi possível gerar o relatório.' });
    } finally { ocupado = false; }
}

function gerar(req, res) { return gerarRede(req, res, false); }
function enviar(req, res) { return gerarRede(req, res, true); }
module.exports = { gerar, enviar, exigirEmpresa };
