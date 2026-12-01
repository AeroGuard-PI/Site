const { validateReportPayload } = require('./reportPdfService');

const iso = value => new Date(value).toISOString();
const numero = value => value == null ? 'não registrado' : value.toLocaleString('pt-BR', { maximumSignificantDigits: 4 });
const mb = value => value == null ? null : value / 1000000;

function grafico(id, title, unit, pontos, inicio, fim) {
    if (!pontos.length) return null;
    const serie = [{ instante: +new Date(inicio), rx: null, tx: null }, ...pontos, { instante: +new Date(fim), rx: null, tx: null }];
    if (serie.length > 2000) throw Object.assign(new Error('Há muitas interrupções no gráfico. Selecione um período menor.'), { code: 'REPORT_TOO_MANY_POINTS' });
    return { id, title, kind: 'line', labels: serie.map(p => iso(p.instante)), series: [
        { id: 'rx', label: 'Recebimento RX', unit, values: serie.map(p => p.rx) },
        { id: 'tx', label: 'Envio TX', unit, values: serie.map(p => p.tx) }
    ] };
}

function tabela(id, title, labels, rows) {
    return { id, title, columns: labels.map((label, i) => ({ key: `column-${i}`, label, value: null })), rows: rows.map(row => row.map(value => value ?? null)) };
}

function montar(dados, { company, issuedBy }) {
    const k = dados.indicadores, p = dados.pacotes, t = dados.tcp;
    const { selecao, periodo } = dados;
    const picoRx = k.picoRx == null ? 'não registrado' : `${numero(k.picoRx)} Mbps`;
    const picoTx = k.picoTx == null ? 'não registrado' : `${numero(k.picoTx)} Mbps`;
    const summary = `Interface ${selecao.interface}: pico RX ${picoRx}; pico TX ${picoTx}. `
        + (t.pressao === true ? 'Foram registrados descartes ou estouros de fila TCP na máquina.'
            : t.pressao === false ? 'Não houve descartes ou estouros de fila nas leituras TCP disponíveis.' : 'Não há leituras suficientes das filas TCP.');
    const diagnostics = [], recommendations = [];
    if (t.pressao === true) {
        diagnostics.push({ classification: 'Pressão nas filas TCP', severity: 'warning', text: `${numero(t.descartes)} descartes (ListenDrops) e ${numero(t.filaExcedida)} estouros (ListenOverflows). Último registro: ${t.pressaoEm ? iso(t.pressaoEm) : 'horário não registrado'}.` });
        recommendations.push({ classification: 'Investigar o horário da ocorrência', severity: 'warning', text: 'Abra o trecho da pressão TCP e compare os pacotes e as conexões com os logs do serviço atendido. Verifique carga e filas antes de atribuir uma causa.' });
    }
    if ([k.errosRx, k.errosTx, k.descartesRx].some(v => v > 0)) {
        diagnostics.push({ classification: 'Erros e descartes da interface', severity: 'warning', text: `Recepção: ${numero(k.errosRx)} erros e ${numero(k.descartesRx)} descartes. Envio: ${numero(k.errosTx)} erros. Totais nos trechos com duração registrada.` });
        recommendations.push({ classification: 'Conferir a interface', severity: 'warning', text: 'Localize as ocorrências no gráfico e confira os contadores da interface e os registros do sistema no mesmo horário.' });
    }
    if (!recommendations.length) recommendations.push({ classification: 'Acompanhamento', severity: 'info', text: 'Use os picos de tráfego e pacotes para localizar os horários a investigar. Um pico isolado não identifica saturação nem ataque.' });
    const limitations = ['Horários do relatório em UTC. RX indica recebimento; TX, envio.',
        'As conexões e filas TCP pertencem à máquina inteira; o tráfego e os pacotes pertencem à interface selecionada.',
        'Médias, volumes e cobertura consideram somente os intervalos com duração registrada. Cobertura não representa disponibilidade da rede.',
        'Os contadores locais não medem latência nem perda de ponta a ponta e não identificam, sozinhos, um ataque.',
        ...dados.observacoes];
    if (k.coberturaPct == null) limitations.push('O histórico básico contém Mbps, sem duração dos intervalos. Cobertura, médias e volumes não estão disponíveis.');
    const ocorrencias = dados.ocorrencias;
    if (dados.totalOcorrencias > ocorrencias.length) limitations.push(`São exibidas as ${ocorrencias.length} ocorrências mais recentes de ${dados.totalOcorrencias} registros no período.`);
    const payload = {
        contractVersion: '1.0', report: { type: 'network-analysis', title: 'Análise de rede', subtitle: `${selecao.hostname} · ${selecao.interface}` },
        company, issuedBy, issuedAt: iso(dados.geradoEm),
        scope: { machines: [{ id: selecao.maquinaId, hostname: selecao.hostname }], filters: [
            { key: 'interface', label: 'Interface', value: selecao.interface },
            { key: 'source', label: 'Coleta', value: dados.fonte === 'AMPLIADA' ? 'Com detalhes da interface' : 'Histórico básico de Mbps' },
            { key: 'tcp_scope', label: 'TCP', value: 'Máquina inteira' }
        ] },
        period: { start: iso(periodo.inicio), end: iso(periodo.fim) },
        dataCoverage: { captureCount: dados.quantidadeAmostras, expectedCaptureCount: null, ratio: k.coberturaPct == null ? null : k.coberturaPct / 100 },
        executiveSummary: summary,
        indicators: [
            ['rx_current', 'Recebimento atual', k.rxAtual, 'Mbps'], ['tx_current', 'Envio atual', k.txAtual, 'Mbps'],
            ['rx_peak', 'Pico RX', k.picoRx, 'Mbps'], ['tx_peak', 'Pico TX', k.picoTx, 'Mbps'],
            ['rx_packets_peak', 'Pico de pacotes RX', p.picoRx, 'pps'], ['tx_packets_peak', 'Pico de pacotes TX', p.picoTx, 'pps'],
            ['rx_volume', 'Volume recebido', mb(k.volumeRxBytes), 'MB'], ['tx_volume', 'Volume enviado', mb(k.volumeTxBytes), 'MB']
        ].map(([key, label, value, unit]) => ({ key: `network.${key}`, label, value: value ?? null, unit })),
        diagnostics, recommendations,
        charts: [grafico('network-traffic', 'Tráfego ao longo do tempo', 'Mbps', dados.serie, periodo.inicio, periodo.fim),
            grafico('network-packets', 'Pacotes ao longo do tempo', 'pps', p.serie, periodo.inicio, periodo.fim)].filter(Boolean),
        tables: [
            tabela('network-summary', 'Resumo da interface', ['Indicador', 'Recebimento RX', 'Envio TX'], [
                ['Média ponderada (Mbps)', k.mediaRx, k.mediaTx], ['Última taxa de pacotes (pps)', p.rxAtual, p.txAtual],
                ['Horário do pico de tráfego', k.picoRxEm, k.picoTxEm], ['Horário do pico de pacotes', p.picoRxEm, p.picoTxEm],
                ['Erros registrados', k.errosRx, k.errosTx], ['Descartes registrados', k.descartesRx, null]
            ]),
            tabela('network-tcp', 'Conexões e filas TCP — máquina inteira', ['Indicador', 'Registro'], [
                ['Conexões estabelecidas', t.estabelecidas], ['Conexões incompletas (SYN-RECV)', t.synRecebidos],
                ['Pico de SYN-RECV', t.picoSyn], ['Descartes (ListenDrops)', t.descartes], ['Fila excedida (ListenOverflows)', t.filaExcedida],
                ['Respostas com SYN cookies', t.synCookies], ['Última leitura TCP', t.coletadoEm]
            ]),
            tabela('network-occurrences', 'Ocorrências de rede', ['Horário UTC', 'Origem', 'Registro', 'Quantidade'],
                ocorrencias.map(o => [iso(o.instante), o.origem, o.descricao, o.quantidade])),
            tabela('network-collection', 'Dados da coleta', ['Indicador', 'Registro'], [
                ['Última medição de tráfego', k.ultimoColetadoEm], ['Última medição de pacotes', p.coletadoEm],
                ['Estado da interface', k.estado], ['Estado registrado em', k.estadoEm],
                ['Intervalos usados nos totais', k.intervalosValidos], ['Tempo observado (segundos)', k.duracaoObservadaSegundos]
            ])
        ], limitations,
        extensions: { 'aeroguard.redes': { interface: selecao.interface, totalOccurrences: dados.totalOcorrencias } }
    };
    validateReportPayload(payload);
    return payload;
}

module.exports = { montar };
