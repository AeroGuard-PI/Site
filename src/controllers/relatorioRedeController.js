const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const monitoramento = require('./redeController');
const usuarios = require('../models/usuarioModel');
const pdf = require('../services/reportPdfService');
const redeReport = require('../services/redeReportService');
const slack = require('../services/redeSlackService');
const trabalhos = new Map();
let ocupado = false;

const limpeza = setInterval(() => {
    for (const [id, trabalho] of trabalhos) {
        if (Date.now() - trabalho.criadoEm > 15 * 60000 && trabalho.status !== 'PROCESSANDO') {
            trabalhos.delete(id);
            fs.rm(trabalho.diretorio, { recursive: true, force: true }).catch(() => {});
        }
    }
}, 60000);
limpeza.unref();

function exigirEmpresa(req, res, next) {
    if (Number(req.params.empresaId) !== Number(req.usuarioAutenticado.empresaId)) {
        return res.status(403).json({ mensagem: 'Empresa não autorizada.' });
    }
    next();
}

async function concluir(trabalho, dados, emissor, enviarSlack, liberar) {
    try {
        const payload = redeReport.montar(dados, {
            company: { id: Number(emissor.empresaId), name: emissor.empresaNome },
            issuedBy: { id: Number(emissor.id), name: emissor.nome }
        });
        const buffer = await pdf.generateReportPdf(payload);
        await fs.writeFile(trabalho.arquivo, buffer, { mode: 0o600 });
        let envio = { status: 'NAO_SOLICITADO', mensagem: 'PDF disponível para download.' };
        if (enviarSlack) {
            try {
                await slack.enviar({ empresaId: emissor.empresaId, pdf: buffer,
                    filename: 'relatorio-rede.pdf', title: 'Relatório de rede — AeroGuard' });
                envio = { status: 'ENVIADO', mensagem: 'PDF enviado ao Slack.' };
            } catch (error) {
                envio = { status: error.code === 'SLACK_DELIVERY_UNKNOWN' ? 'NAO_CONFIRMADO' : 'FALHOU',
                    codigo: error.slackReportError ? error.code : 'SLACK_FAILED',
                    mensagem: 'PDF gerado. ' + (error.slackReportError ? error.message : 'Não foi possível concluir o envio pelo Slack.') };
            }
            console.info('Relatório de rede Slack:', { resultado: envio.status, codigo: envio.codigo || 'SLACK_SENT',
                empresaId: Number(emissor.empresaId), usuarioId: Number(emissor.id), maquinaId: dados.selecao.maquinaId });
        }
        trabalho.resultado = { arquivo: 'relatorio-rede.pdf', envio };
        trabalho.status = 'CONCLUIDO';
    } catch (error) {
        trabalho.status = 'ERRO';
        trabalho.mensagem = error.code === 'REPORT_BUSY' ? 'Gerador ocupado. Tente novamente.'
            : error.code === 'REPORT_TOO_MANY_POINTS' ? error.message : 'Não foi possível gerar o PDF.';
    } finally { liberar(); }
}

async function gerar(req, res) {
    res.set('Cache-Control', 'no-store');
    if (req.body.enviarSlack !== undefined && typeof req.body.enviarSlack !== 'boolean') {
        return res.status(400).json({ mensagem: 'Opção de envio inválida.' });
    }
    let liberar, delegado = false;
    try {
        if (ocupado) throw Object.assign(new Error('Gerador ocupado'), { code: 'REPORT_BUSY' });
        ocupado = true;
        liberar = () => { ocupado = false; };
        const { id: usuarioId, empresaId } = req.usuarioAutenticado;
        const [dados, emissores] = await Promise.all([
            monitoramento.consultarRede(empresaId, req.query), usuarios.identificarEmissor(usuarioId, empresaId)
        ]);
        if (!emissores.length) return res.status(403).json({ mensagem: 'Emissor não autorizado.' });
        if (!dados.selecao.interface) return res.status(422).json({ mensagem: 'Selecione uma máquina com interface registrada.' });
        const diretorio = await fs.mkdtemp(path.join(os.tmpdir(), 'aeroguard-redes-'));
        const id = randomUUID();
        const trabalho = { empresaId: String(empresaId), diretorio, arquivo: path.join(diretorio, 'relatorio-rede.pdf'),
            criadoEm: Date.now(), status: 'PROCESSANDO' };
        trabalhos.set(id, trabalho);
        delegado = true;
        concluir(trabalho, dados, emissores[0], req.body.enviarSlack === true, liberar);
        return res.status(202).json({ id, status: trabalho.status });
    } catch (error) {
        if (error.code === 'REPORT_BUSY') return res.status(503).set('Retry-After', '5').json({ mensagem: 'Gerador ocupado. Tente novamente.' });
        return res.status(error.status || 500).json({ mensagem: error.status ? error.message : 'Não foi possível iniciar o relatório.' });
    } finally { if (!delegado) liberar?.(); }
}

function encontrar(req) {
    const trabalho = trabalhos.get(req.params.id);
    return trabalho?.empresaId === String(req.usuarioAutenticado.empresaId)
        && (trabalho.status === 'PROCESSANDO' || Date.now() - trabalho.criadoEm <= 15 * 60000) ? trabalho : null;
}

function consultar(req, res) {
    const trabalho = encontrar(req);
    res.set('Cache-Control', 'no-store');
    if (!trabalho) return res.status(404).json({ mensagem: 'Relatório não encontrado ou expirado.' });
    return res.json({ status: trabalho.status, mensagem: trabalho.mensagem, resultado: trabalho.resultado,
        download: trabalho.status === 'CONCLUIDO' ? `/monitoramento/redes/${trabalho.empresaId}/relatorios/${req.params.id}/pdf` : null });
}

function baixar(req, res) {
    const trabalho = encontrar(req);
    res.set('Cache-Control', 'no-store');
    if (!trabalho || trabalho.status !== 'CONCLUIDO') return res.status(404).json({ mensagem: 'Relatório não encontrado ou expirado.' });
    return res.download(trabalho.arquivo, 'AeroGuard-Relatorio-Rede.pdf');
}

module.exports = { gerar, consultar, baixar, exigirEmpresa };
