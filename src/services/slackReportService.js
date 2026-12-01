const ativos = new Set();
const TIMEOUT_MS = 15000;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const CHANNEL_ID = /^[CG][A-Z0-9]{8,}$/;
const CHANNEL_NAME = /^#[a-z0-9_-]{1,80}$/;

function falha(code, status, message, retryAfter) {
    return Object.assign(new Error(message), { code, status, retryAfter, slackReportError: true });
}
const indisponivel = () => falha('SLACK_NOT_CONFIGURED', 503, 'Envio pelo Slack não configurado.');
const naoAutorizado = () => falha('SLACK_CHANNEL_DENIED', 403, 'Canal Slack não autorizado para esta empresa.');
const incerto = () => falha('SLACK_DELIVERY_UNKNOWN', 502, 'Não foi possível confirmar o envio. Confira o canal Slack antes de tentar novamente.');

// O mapa privado autoriza relatórios independentemente das preferências de alertas.
function resolverDestino(empresaId, env = process.env) {
    if (!env.SLACK_BOT_TOKEN?.trim() || !env.SLACK_CHANNELS_JSON) throw indisponivel();
    let mapa;
    try { mapa = JSON.parse(env.SLACK_CHANNELS_JSON); } catch (_) { throw indisponivel(); }
    if (!mapa || typeof mapa !== 'object' || Array.isArray(mapa)) throw indisponivel();
    const ids = new Set();
    for (const [empresa, destino] of Object.entries(mapa)) {
        if (!/^[1-9]\d*$/.test(empresa) || !destino || typeof destino !== 'object' ||
            typeof destino.channelId !== 'string' || !CHANNEL_ID.test(destino.channelId) ||
            (destino.channelName !== undefined && (typeof destino.channelName !== 'string' || !CHANNEL_NAME.test(destino.channelName))) ||
            ids.has(destino.channelId)) throw indisponivel();
        ids.add(destino.channelId);
    }
    const destino = Object.hasOwn(mapa, String(empresaId)) ? mapa[String(empresaId)] : null;
    if (!destino) throw naoAutorizado();
    return destino.channelId;
}

function erroSlack(code) {
    if (['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'not_allowed_token_type', 'missing_scope'].includes(code)) {
        return falha('SLACK_CREDENTIALS', 503, 'Credenciais ou permissões do aplicativo Slack inválidas.');
    }
    if (['channel_not_found', 'invalid_channel', 'not_in_channel', 'no_permission', 'access_denied', 'is_archived', 'posting_to_general_channel_denied', 'posting_to_channel_denied', 'restricted_action'].includes(code)) {
        return falha('SLACK_CHANNEL_UNAVAILABLE', 502, 'O aplicativo Slack não pode enviar arquivos ao canal autorizado.');
    }
    return null;
}

function limitado(res) {
    const valor = res.headers.get('retry-after');
    const retryAfter = /^\d{1,7}$/.test(valor || '') ? Math.max(1, Number(valor)) : 60;
    return falha('SLACK_RATE_LIMIT', 429, 'Limite de solicitações do Slack atingido. Tente novamente mais tarde.', retryAfter);
}

// Inclui leitura do corpo no timeout. Não segue redirecionamentos e não repete chamadas.
async function operacao(url, options, { etapa, fetchImpl, timeoutMs, json }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const conclusao = etapa === 'complete';
    let res;
    try {
        res = await fetchImpl(url, { ...options, redirect: 'error', signal: controller.signal });
        if (res.status === 429) throw limitado(res);
        if (!res.ok || (!json && res.status !== 200)) {
            if (conclusao) throw incerto();
            throw falha('SLACK_HTTP_ERROR', 502, 'Falha na comunicação com o Slack.');
        }
        if (!json) {
            // Libera o corpo da resposta sem reter conteúdo que não será utilizado.
            if (res.body) await res.body.cancel();
            return;
        }
        const data = await res.json();
        if (data?.ok === true) return data;
        if (data?.ok === false && data.error === 'ratelimited') throw limitado(res);
        if (data?.ok === false) {
            const erro = erroSlack(data.error);
            if (erro) throw erro;
        }
        if (conclusao) throw incerto();
        throw falha('SLACK_API_ERROR', 502, 'O Slack recusou a solicitação de upload.');
    } catch (error) {
        if (error?.slackReportError) throw error;
        if (conclusao) throw incerto();
        if (controller.signal.aborted) throw falha('SLACK_TIMEOUT', 504, 'Tempo limite de comunicação com o Slack atingido.');
        throw falha('SLACK_NETWORK_ERROR', 502, 'Não foi possível comunicar com o Slack.');
    } finally {
        if (res?.body && !res.bodyUsed && !res.body.locked) {
            try { await res.body.cancel(); } catch (_) { /* não mascara a falha original */ }
        }
        clearTimeout(timer);
    }
}

function validarUpload(data) {
    let url;
    try { url = new URL(data.upload_url); } catch (_) { /* resposta inválida */ }
    if (!url || url.protocol !== 'https:' || url.hostname !== 'files.slack.com' || url.port ||
        url.username || url.password || url.hash || !url.pathname.startsWith('/upload/v1/') ||
        typeof data.file_id !== 'string' || !/^F[A-Z0-9]{8,}$/.test(data.file_id)) {
        throw falha('SLACK_INVALID_UPLOAD', 502, 'O Slack retornou dados de upload inválidos.');
    }
    return url.href;
}

async function enviar(args, { fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
    const token = process.env.SLACK_BOT_TOKEN?.trim();
    if (!token) throw indisponivel();
    if (typeof args.canal !== 'string' || !CHANNEL_ID.test(args.canal)) throw naoAutorizado();
    // Defesa em profundidade para futuros adaptadores que reutilizem o serviço.
    if (resolverDestino(args.empresaId) !== args.canal) throw naoAutorizado();
    if (!Buffer.isBuffer(args.pdf) || !args.pdf.length || args.pdf.length > MAX_PDF_BYTES) {
        throw falha('SLACK_INVALID_PDF', 422, 'PDF inválido ou superior ao limite de 10 MB para envio.');
    }
    const chave = `${args.empresaId}:${args.canal}`;
    if (ativos.has(chave)) throw falha('SLACK_BUSY', 503, 'Envio já em andamento. Tente novamente mais tarde.', 5);
    ativos.add(chave);
    const api = (method, body, etapa, form = false) => operacao(`https://slack.com/api/${method}`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
        body: form ? new URLSearchParams(body) : JSON.stringify(body)
    }, { etapa, fetchImpl, timeoutMs, json: true });
    try {
        const dados = await api('files.getUploadURLExternal', { filename: args.filename, length: String(args.pdf.length) }, 'url', true);
        const url = validarUpload(dados);
        await operacao(url, { method: 'POST', body: args.pdf, headers: { 'Content-Type': 'application/octet-stream' } }, { etapa: 'upload', fetchImpl, timeoutMs, json: false });
        const resultado = await api('files.completeUploadExternal', { files: [{ id: dados.file_id, title: args.title }], channel_id: args.canal, ...(args.comment ? { initial_comment: args.comment } : {}) }, 'complete');
        if (!Array.isArray(resultado.files) || !resultado.files.some(file => file?.id === dados.file_id)) throw incerto();
        return { ok: true };
    } finally { ativos.delete(chave); }
}

module.exports = { resolverDestino, enviar };
