"use strict";

const { resumirSerie } = require("./analiseRede");
const camposTcp = {
    "TCP ESTABLISHED": "estabelecidas", "TCP SYN-RECV": "synRecebidos",
    "TCP ListenDrops": "descartes", "TCP ListenOverflows": "filaExcedida", "TCP SyncookiesSent": "synCookies"
};
const descricoes = {
    "TCP ListenDrops": "TCP: descartes em sockets de escuta.",
    "TCP ListenOverflows": "TCP: fila de conexões excedida.",
    "TCP SyncookiesSent": "TCP: respostas com SYN cookies."
};
const numero = n => n !== null && n !== undefined && Number.isFinite(Number(n)) && Number(n) >= 0
    && Number(n) <= Number.MAX_SAFE_INTEGER ? Number(n) : null;

function analisarSinais(leituras, resumosTcp, eventos, inicio, fim, intervalos = []) {
    const de = new Date(inicio).getTime(), ate = new Date(fim).getTime();
    const contextos = new Map(intervalos.map(i => [Math.round(new Date(i.coletado_em).getTime() / 1000), i]));
    const porInstante = new Map();
    for (const l of leituras) {
        const original = new Date(l.data_hora).getTime();
        if (!Number.isFinite(original) || original < de || original >= ate) continue;
        const contexto = contextos.get(Math.round(original / 1000));
        const instante = contexto ? new Date(contexto.coletado_em).getTime() : original;
        if (instante < de || instante >= ate) continue;
        const p = porInstante.get(instante) || { instante, rx: null, tx: null, inicio: contexto?.inicio_em ? new Date(contexto.inicio_em).getTime() : null };
        if (l.tipo.startsWith("RX pps - ")) p.rx = numero(l.valor);
        if (l.tipo.startsWith("TX pps - ")) p.tx = numero(l.valor);
        porInstante.set(instante, p);
    }
    const ordenados = [...porInstante.values()].sort((a, b) => a.instante - b.instante);
    const pontos = [];
    for (let i = 0; i < ordenados.length; i++) {
        const atual = ordenados[i], anterior = ordenados[i - 1];
        if (anterior && (atual.inicio === null ? atual.instante - anterior.instante > 15000 : atual.inicio > anterior.instante + 1000)) {
            pontos.push({ instante: anterior.instante + 1, rx: null, tx: null });
        }
        pontos.push({ instante: atual.instante, rx: atual.rx, tx: atual.tx });
    }
    const pacotes = { rxAtual: ordenados.at(-1)?.rx ?? null, txAtual: ordenados.at(-1)?.tx ?? null,
        picoRx: null, picoTx: null, picoRxEm: null, picoTxEm: null,
        coletadoEm: ordenados.length ? new Date(ordenados.at(-1).instante).toISOString() : null,
        serie: resumirSerie(pontos) };
    for (const [campo, sufixo] of [["rx", "Rx"], ["tx", "Tx"]]) {
        for (const p of ordenados) {
            if (p[campo] !== null && (pacotes["pico" + sufixo] === null || p[campo] > pacotes["pico" + sufixo])) {
                pacotes["pico" + sufixo] = p[campo];
                pacotes["pico" + sufixo + "Em"] = new Date(p.instante).toISOString();
            }
        }
    }
    const tcp = { estabelecidas: null, synRecebidos: null, descartes: null, filaExcedida: null,
        synCookies: null, picoSyn: null, picoSynEm: null, coletadoEm: null, pressao: null, pressaoEm: null, totalOcorrencias: 0 };
    for (const r of resumosTcp) {
        const campo = camposTcp[r.tipo];
        if (!campo) continue;
        tcp[campo] = numero(descricoes[r.tipo] ? r.total : r.atual);
        if (descricoes[r.tipo]) tcp.totalOcorrencias += numero(r.ocorrencias) || 0;
        const t = new Date(r.atualizadoEm).getTime();
        if (Number.isFinite(t) && t >= de && t < ate && (!tcp.coletadoEm || t > new Date(tcp.coletadoEm).getTime())) tcp.coletadoEm = new Date(t).toISOString();
        if (campo === "synRecebidos") { tcp.picoSyn = numero(r.pico); tcp.picoSynEm = r.picoEm ? new Date(r.picoEm).toISOString() : null; }
        if (["descartes", "filaExcedida"].includes(campo) && tcp[campo] > 0 && r.ultimaOcorrenciaEm) {
            const instante = new Date(r.ultimaOcorrenciaEm).getTime();
            if (Number.isFinite(instante) && instante >= de && instante < ate
                && (!tcp.pressaoEm || instante > new Date(tcp.pressaoEm).getTime())) tcp.pressaoEm = new Date(instante).toISOString();
        }
    }
    tcp.pressao = tcp.descartes > 0 || tcp.filaExcedida > 0 ? true
        : tcp.descartes !== null && tcp.filaExcedida !== null ? false : null;
    const ocorrencias = eventos.filter(e => descricoes[e.tipo] && numero(e.valor) > 0)
        .map(e => ({ instante: new Date(e.data_hora).getTime(), tipo: e.tipo,
            descricao: descricoes[e.tipo], quantidade: numero(e.valor), origem: "TCP da máquina" }))
        .filter(e => Number.isFinite(e.instante) && e.instante >= de && e.instante < ate);
    return { pacotes, tcp, ocorrencias };
}

module.exports = { analisarSinais };
