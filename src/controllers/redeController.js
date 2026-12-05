const redeModel = require("../models/redeModel");
const slackReport = require("../services/slackReportService");

async function consultarRede(empresa, query = {}) {
    const idValido = v => typeof v === "string" && /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v));
    function falhar(status, mensagem) {
        throw Object.assign(new Error(mensagem), { status });
    }
    if (!idValido(String(empresa))) falhar(400, "Empresa inválida.");
    if (query.maquinaId !== undefined && !idValido(query.maquinaId)) falhar(400, "Máquina inválida.");
    if (query.interface !== undefined && (typeof query.interface !== "string" || !query.interface.length
        || query.interface.length > 49 || /[\u0000-\u001f]/.test(query.interface))) falhar(400, "Interface inválida.");
    const horas = { "1h": 1, "6h": 6, "24h": 24, "7d": 168 };
    const periodo = query.periodo || "1h";
    if (!Object.hasOwn(horas, periodo)) falhar(400, "Período inválido.");
    if (query.fonte !== undefined && query.fonte !== "basica") falhar(400, "Fonte inválida.");
    let fim = new Date(), inicio = new Date(fim.getTime() - horas[periodo] * 3600000);
    if (query.inicio !== undefined || query.fim !== undefined) {
        const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
        if (typeof query.inicio !== "string" || typeof query.fim !== "string"
            || !iso.test(query.inicio) || !iso.test(query.fim)) falhar(400, "Janela inválida.");
        inicio = new Date(query.inicio); fim = new Date(query.fim);
        if (!Number.isFinite(inicio.getTime()) || !Number.isFinite(fim.getTime()) || fim <= inicio
            || fim - inicio > 168 * 3600000 || fim.getTime() > Date.now() + 1000
            || inicio.toISOString().slice(0, 19) !== query.inicio.slice(0, 19)
            || fim.toISOString().slice(0, 19) !== query.fim.slice(0, 19)) falhar(400, "Janela inválida.");
    }
    const empresaId = Number(empresa);
    const [empresas, maquinas, ampliada, configuracoes, slack] = await Promise.all([
        redeModel.empresaRede(empresaId), redeModel.listarMaquinas(empresaId),
        redeModel.possuiDetalhesRede(empresaId), redeModel.configuracoesRede(empresaId),
        slackReport.resolverDestino(empresaId).catch(erro => {
            if (erro.slackReportError) return null;
            throw erro;
        })
    ]);
    if (!empresas.length) falhar(404, "Empresa não encontrada.");
    const interfaces = await redeModel.interfacesRede(empresaId, ampliada);
    const maquina = query.maquinaId ? maquinas.find(m => m.id === Number(query.maquinaId)) : maquinas[0];
    if (query.maquinaId && !maquina) falhar(404, "Máquina não encontrada nesta empresa.");
    const disponiveis = interfaces.filter(i => i.maquinaId === maquina?.id);
    const interfaceNome = query.interface || disponiveis[0]?.interface || null;
    if (query.interface && !disponiveis.some(i => i.interface === query.interface)) falhar(404, "Interface não encontrada nesta máquina.");
    let fonte = ampliada && query.fonte !== "basica" ? "AMPLIADA" : "BASICA";
    let linhas = maquina && interfaceNome
        ? await redeModel.serieRede(empresaId, maquina.id, interfaceNome, inicio, fim, fonte === "AMPLIADA") : [];
    if (fonte === "AMPLIADA" && !linhas.length) {
        fonte = "BASICA";
        linhas = maquina && interfaceNome
            ? await redeModel.serieRede(empresaId, maquina.id, interfaceNome, inicio, fim, false) : [];
    }
    if (linhas.length > (fonte === "AMPLIADA" ? 200000 : 400000)) falhar(422, "Há muitas leituras. Selecione uma janela menor.");
    const basicas = fonte === "AMPLIADA" && maquina && interfaceNome
        ? await redeModel.serieRede(empresaId, maquina.id, interfaceNome, inicio, fim, false) : [];
    if (basicas.length > 400000) falhar(422, "Há muitas leituras. Selecione uma janela menor.");
    const analise = require("../models/analiseRede").analisarRede(linhas, fonte, inicio, fim, basicas);
    const sinais = maquina && interfaceNome ? await Promise.all([
        redeModel.pacotesRede(empresaId, maquina.id, interfaceNome, inicio, fim),
        redeModel.tcpRede(empresaId, maquina.id, inicio, fim),
        redeModel.ocorrenciasTcp(empresaId, maquina.id, inicio, fim)
    ]) : [[], [], []];
    if (sinais[0].length > 250000) falhar(422, "Há muitas leituras. Selecione uma janela menor.");
    const detalhes = require("../models/analiseSinaisRede").analisarSinais(sinais[0], sinais[1], sinais[2],
        inicio, fim, fonte === "AMPLIADA" ? linhas : []);
    analise.ocorrencias = [...analise.ocorrencias.map(o => ({ ...o, origem: interfaceNome })), ...detalhes.ocorrencias]
        .sort((a, b) => b.instante - a.instante).slice(0, 100);
    analise.totalOcorrencias += detalhes.tcp.totalOcorrencias;
    const ativa = id => configuracoes.find(c => c.maquina_id === id)?.disponibilidade === 1;
    if (maquina && !ativa(maquina.id)) analise.observacoes.unshift("A coleta de rede está desabilitada para esta máquina.");
    return {
        empresa: empresas[0], maquinas, interfaces: interfaces.map(i => ({ ...i, ativa: ativa(i.maquinaId) })),
        selecao: { maquinaId: maquina?.id || null, hostname: maquina?.hostname || null,
            interface: interfaceNome, ativa: maquina ? ativa(maquina.id) : false },
        periodo: { id: periodo, inicio, fim }, geradoEm: new Date(), fonte, possuiColetaAmpliada: ampliada,
        configuracaoSlack: slack ? { canal_relatorios: slack } : null,
        pacotes: detalhes.pacotes, tcp: detalhes.tcp,
        ...analise
    };
}

async function analiseRede(req, res) {
    try {
        res.json(await consultarRede(req.params.empresaId, req.query));
    } catch (erro) {
        res.status(erro.status || 500).json({ mensagem: erro.status ? erro.message : "Não foi possível consultar a análise de rede." });
    }
}

module.exports = { analiseRede, consultarRede };
