const model = require('../models/redeModel');
const slack = require('./slackReportService');

function falha(code, status, message) {
    return Object.assign(new Error(message), { code, status, slackReportError: true });
}

async function resolverDestino(empresaId) {
    if (!process.env.SLACK_BOT_TOKEN?.trim()) throw falha('SLACK_NOT_CONFIGURED', 503, 'Envio pelo Slack não configurado.');
    const [configuracao] = await model.configuracaoSlackRede(empresaId);
    if (!configuracao?.ativo) throw falha('SLACK_DISABLED', 503, 'O envio ao Slack está desativado para esta empresa.');
    if (typeof configuracao.canal !== 'string' || !/^[CG][A-Z0-9]{8,}$/.test(configuracao.canal)) {
        throw falha('SLACK_CHANNEL_INVALID', 422, 'Cadastre o ID do canal Slack na configuração da empresa.');
    }
    return configuracao.canal;
}

async function enviar(args) {
    const canal = await resolverDestino(args.empresaId);
    return slack.enviar({ ...args, canal }, { resolverDestinoImpl: resolverDestino });
}

module.exports = { resolverDestino, enviar };
