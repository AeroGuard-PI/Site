"use strict";

function numero(valor) {
    if (valor === null || valor === undefined) return null;
    const n = Number(valor);
    return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

function instante(valor) {
    if (!valor) return null;
    const n = new Date(valor).getTime();
    return Number.isFinite(n) ? n : null;
}

function resumirSerie(serie, limite = 360) {
    if (serie.length <= limite) return serie;
    const passo = Math.ceil(serie.length / Math.max(1, Math.floor(limite / 6)));
    const indices = new Set();
    for (let i = 0; i < serie.length; i += passo) {
        const grupo = serie.slice(i, i + passo);
        indices.add(i);
        indices.add(i + grupo.length - 1);
        for (const campo of ["rx", "tx"]) {
            const validos = grupo.map((p, j) => ({ valor: p[campo], j })).filter(p => p.valor !== null);
            if (validos.length) {
                indices.add(i + validos.reduce((a, b) => a.valor < b.valor ? a : b).j);
                indices.add(i + validos.reduce((a, b) => a.valor > b.valor ? a : b).j);
            }
        }
    }
    // As bordas de dados ausentes têm prioridade sobre o alvo de pontos.
    for (let i = 1; i < serie.length; i++) {
        if (["rx", "tx"].some(c => (serie[i][c] === null) !== (serie[i - 1][c] === null))) {
            indices.add(i - 1);
            indices.add(i);
        }
    }
    return [...indices].sort((a, b) => a - b).map(i => serie[i]);
}

function analisarRede(linhas, fonte, inicio, fim, historicoBasico = []) {
    const de = new Date(inicio).getTime();
    const ate = new Date(fim).getTime();
    const ampliada = fonte === "AMPLIADA";
    const porInstante = new Map();
    const basicas = fonte === "AMPLIADA" ? historicoBasico : linhas;
    for (const linha of basicas) {
        const t = instante(linha.data_hora);
        if (t === null || t < de || t >= ate) continue;
        const ponto = porInstante.get(t) || { instante: t, rx: null, tx: null, inicio: null, basica: true };
        if (linha.tipo.startsWith("Download - ")) ponto.rx = numero(linha.valor);
        if (linha.tipo.startsWith("Upload - ")) ponto.tx = numero(linha.valor);
        porInstante.set(t, ponto);
    }
    const amostras = new Map([...porInstante.values()].map(p => [Math.round(p.instante / 1000), p]));
    const ocorrencias = [];
    const registrar = (t, tipo, descricao, quantidade = null) => ocorrencias.push({ instante: t, tipo, descricao, quantidade });
    const estados = { UP: "UP", DOWN: "DOWN", LOWER_LAYER_DOWN: "LOWER_LAYER_DOWN", UNKNOWN: "UNKNOWN", DORMANT: "DORMANT", TESTING: "TESTING", NOT_PRESENT: "NOT_PRESENT" };
    const motivos = {
        PRIMEIRA_LEITURA: "Nova sequência de medições iniciada.",
        CONTADOR_REINICIADO: "Os contadores reiniciaram; a taxa desta medição não foi calculada.",
        INTERFACE_ALTERADA: "O endereço da interface mudou; foi criada uma nova referência.",
        RELOGIO_ALTERADO: "O relógio mudou; a comparação entre as medições foi descartada.",
        TEMPO_INVALIDO: "A duração da medição não pôde ser usada no cálculo.",
        LEITURAS_DUPLICADAS: "Há registros repetidos neste horário; os totais desta medição não foram calculados."
    };
    const contadores = { errosRx: [], errosTx: [], descartesRx: [] };
    const campos = { errosRx: "delta_rx_erros", errosTx: "delta_tx_erros", descartesRx: "delta_rx_descartes" };
    const integridade = Array.from({ length: 60 }, (_, i) => ({
        instante: de + (i + 0.5) * (ate - de) / 60, errosRx: null, errosTx: null, descartesRx: null
    }));
    let bytesRx = 0, bytesTx = 0, duracaoNs = 0, incluidos = 0, rejeitados = 0;
    let fimAnterior = null, ultimo = null, estadoAnterior = null, fimCobertura = null, coberturaMs = 0;
    let inicioCoberto = null, fimCoberto = null;

    for (const linha of ampliada ? linhas : []) {
        const t = instante(linha.coletado_em || linha.data_hora);
        if (t === null || t < de || t >= ate) continue;
        ultimo = linha;
        const estado = estados[linha.estado_operacional];
        if (estado && ((estadoAnterior && estado !== estadoAnterior) || (!estadoAnterior && ["DOWN", "LOWER_LAYER_DOWN"].includes(estado)))) {
            registrar(t, "ESTADO", estadoAnterior ? `Estado informado: ${estadoAnterior} para ${estado}.` : `Estado informado: ${estado}.`);
        }
        estadoAnterior = estado || estadoAnterior;
        const inicioMs = instante(linha.inicio_em);
        const ns = numero(linha.duracao_ns);
        const rx = numero(linha.delta_rx_bytes), tx = numero(linha.delta_tx_bytes);
        const valido = !linha.motivo_intervalo && inicioMs !== null && ns > 0 && rx !== null && tx !== null && inicioMs < t
            && Math.abs((t - inicioMs) * 1e6 - ns) <= 1e9;
        if (!valido || (fimAnterior !== null && inicioMs < fimAnterior)) {
            amostras.set(Math.round(t / 1000), { instante: t, rx: null, tx: null, inicio: null, basica: false });
            if (motivos[linha.motivo_intervalo]) registrar(t, "COLETA", motivos[linha.motivo_intervalo]);
            rejeitados++;
            continue;
        }
        fimAnterior = t;
        amostras.set(Math.round(t / 1000), { instante: t, rx: rx * 8000 / ns, tx: tx * 8000 / ns, inicio: inicioMs, basica: false });
        const comeco = Math.max(de, inicioMs);
        coberturaMs += Math.max(0, t - Math.max(comeco, fimCobertura === null ? comeco : fimCobertura));
        fimCobertura = t;
        if (inicioMs < de) continue;
        bytesRx += rx;
        bytesTx += tx;
        duracaoNs += ns;
        incluidos++;
        inicioCoberto = inicioCoberto === null ? inicioMs : inicioCoberto;
        fimCoberto = t;
        const indice = Math.min(59, Math.floor((t - de) / (ate - de) * 60));
        for (const [campo, origem] of Object.entries(campos)) {
            const valor = numero(linha[origem]);
            contadores[campo].push(valor);
            if (valor !== null) integridade[indice][campo] = (integridade[indice][campo] ?? 0) + valor;
            if (valor > 0) {
                const descricao = { errosRx: "Erros de recepção (RX).", errosTx: "Erros de transmissão (TX).", descartesRx: "Descartes de recepção (RX)." }[campo];
                registrar(t, campo, descricao, valor);
            }
        }
    }

    const ordenadas = [...amostras.values()].sort((a, b) => a.instante - b.instante);
    const pontos = [];
    for (let i = 0; i < ordenadas.length; i++) {
        const ponto = ordenadas[i], anterior = ordenadas[i - 1];
        if (anterior && (anterior.rx !== null || anterior.tx !== null) && (ponto.rx !== null || ponto.tx !== null)) {
            const lacuna = ponto.inicio !== null
                ? ponto.inicio > anterior.instante + (anterior.basica ? 1000 : 1)
                : ponto.instante - anterior.instante > 15000;
            if (lacuna) pontos.push({ instante: anterior.instante + 1, rx: null, tx: null });
        }
        pontos.push({ instante: ponto.instante, rx: ponto.rx, tx: ponto.tx });
    }
    const ultimaAmostra = ordenadas[ordenadas.length - 1];
    function pico(campo) {
        return pontos.reduce((maior, p) => p[campo] !== null && (!maior || p[campo] > maior[campo]) ? p : maior, null);
    }
    function atual(campo) {
        const final = pontos[pontos.length - 1];
        return final ? final[campo] : null;
    }
    const picoRx = pico("rx"), picoTx = pico("tx");
    const indicadores = {
        rxAtual: atual("rx"), txAtual: atual("tx"), picoRx: picoRx?.rx ?? null, picoTx: picoTx?.tx ?? null,
        picoRxEm: picoRx ? new Date(picoRx.instante).toISOString() : null,
        picoTxEm: picoTx ? new Date(picoTx.instante).toISOString() : null,
        mediaRx: duracaoNs ? bytesRx * 8000 / duracaoNs : null,
        mediaTx: duracaoNs ? bytesTx * 8000 / duracaoNs : null,
        duracaoObservadaSegundos: ampliada ? duracaoNs / 1e9 : null,
        volumeRxBytes: incluidos ? bytesRx : null, volumeTxBytes: incluidos ? bytesTx : null,
        coberturaPct: ampliada ? Math.min(100, coberturaMs / (ate - de) * 100) : null,
        intervalosValidos: ampliada ? incluidos : null, intervalosInvalidos: ampliada ? rejeitados : null,
        inicioCoberto: inicioCoberto === null ? null : new Date(inicioCoberto).toISOString(),
        fimCoberto: fimCoberto === null ? null : new Date(fimCoberto).toISOString(),
        ultimoColetadoEm: ultimaAmostra ? new Date(ultimaAmostra.instante).toISOString() : null,
        ultimoRecebidoEm: ultimo?.recebido_em && !ultimaAmostra?.basica ? new Date(ultimo.recebido_em).toISOString() : null,
        estado: ampliada && ultimo ? ultimo.estado_operacional : null,
        estadoEm: ultimo ? new Date(ultimo.coletado_em).toISOString() : null,
        contadoresParciais: false
    };
    for (const campo of Object.keys(campos)) {
        const validos = contadores[campo].filter(v => v !== null);
        indicadores[campo] = validos.length ? validos.reduce((a, b) => a + b, 0) : null;
        if (validos.length < contadores[campo].length) indicadores.contadoresParciais = true;
    }
    const observacoes = [];
    if (!pontos.length) observacoes.push("Não há medições neste período.");
    if (rejeitados) observacoes.push(`${rejeitados} medições ficaram fora dos cálculos.`);
    if (indicadores.contadoresParciais) observacoes.push("Parte dos dados de erros e descartes está indisponível.");
    const historicoComplementar = ampliada && ordenadas.some(p => p.basica);
    if (historicoComplementar) observacoes.push("Há registros de tráfego sem detalhes da interface.");
    ocorrencias.sort((a, b) => b.instante - a.instante);
    return { indicadores, quantidadeAmostras: ordenadas.length, serie: resumirSerie(pontos), integridade: ampliada ? integridade : [], observacoes,
        historicoComplementar, ocorrencias: ocorrencias.slice(0, 100), totalOcorrencias: ocorrencias.length };
}

module.exports = { analisarRede, resumirSerie };
