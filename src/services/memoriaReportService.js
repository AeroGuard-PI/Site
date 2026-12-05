const memoria = require('../models/memoriaModel');
const monitoramento = require('../models/monitoramentoModel');
const usuarios = require('../models/usuarioModel');
const calculos = require('../controllers/memoriaController');
const analiseCpu = require('../../public/js/cpu-analysis');
const { validateReportPayload } = require('./reportPdfService');

const horas = { '1h': 1, '6h': 6, '24h': 24, '7d': 168 };
const iso = value => new Date(value).toISOString();
function isoSaoPaulo(value) {
    const data = new Date(value);
    const partes = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(data).reduce((resultado, parte) => {
        if (parte.type !== 'literal') resultado[parte.type] = parte.value;
        return resultado;
    }, {});
    return `${partes.year}-${partes.month}-${partes.day}T${partes.hour}:${partes.minute}:${partes.second}.${String(data.getUTCMilliseconds()).padStart(3, '0')}-03:00`;
}
const numero = value => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
const arredondar = value => Math.round((value + Number.EPSILON) * 100) / 100;
const pct = value => value == null ? 'indisponível' : `${Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
const brl = value => value == null ? 'indisponível' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
const MAX_PONTOS_GRAFICO = 2000;

function filtros(query, agora = new Date()) {
    const periodo = query.periodo === undefined ? '6h' : query.periodo;
    if (typeof periodo !== 'string' || !Object.hasOwn(horas, periodo)) throw Object.assign(new Error('Período inválido.'), { status: 400 });
    const referencia = query.referencia === undefined ? agora : new Date(query.referencia);
    if (query.referencia !== undefined && (typeof query.referencia !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(query.referencia))) throw Object.assign(new Error('Referência inválida.'), { status: 400 });
    if (!Number.isFinite(+referencia) || +referencia > +agora) throw Object.assign(new Error('Referência inválida ou futura.'), { status: 400 });
    return { periodo, fim: referencia, inicio: new Date(+referencia - horas[periodo] * 3600000) };
}

function linhaIndicador(key, label, value, unit, minimum, maximum) {
    return { key: `memory.${key}`, label, value: numero(value), unit, ...(minimum !== undefined ? { minimum: numero(minimum) } : {}), ...(maximum !== undefined ? { maximum: numero(maximum) } : {}) };
}

async function montar({ usuario, maquina, query, solicitadoEm = new Date() }) {
    const janela = filtros(query);
    const empresaId = Number(usuario.empresaId);
    const maquinaId = Number(maquina.id);
    const [emissores, paresBrutos, usoBruto, ramBruta, limites, cotacao] = await Promise.all([
        usuarios.identificarEmissor(Number(usuario.id), empresaId),
        memoria.serieEficiencia(empresaId, maquinaId, janela.inicio),
        monitoramento.seriePorComponente(empresaId, maquinaId, 'Memória', janela.inicio),
        memoria.ramTotal(empresaId, maquinaId, janela.fim),
        memoria.limitesMemoria(empresaId, maquinaId),
        calculos.obterCotacaoDolar()
    ]);
    const emissor = emissores[0];
    if (!emissor) throw Object.assign(new Error('Emissor não autorizado.'), { status: 403 });
    const dentroDaJanela = row => {
        const t = new Date(row.data_hora).getTime();
        return Number.isFinite(t) && t >= +janela.inicio && t <= +janela.fim;
    };
    const uso = usoBruto.filter(dentroDaJanela).map(row => ({ ...row, valor: numero(row.valor) }))
        .filter(row => row.valor !== null && row.unidade === '%')
        .sort((a, b) => new Date(a.data_hora) - new Date(b.data_hora));
    const capturasCobertura = analiseCpu.normalizar(
        uso.map(row => ({ ...row, maquina_id: maquinaId })),
        maquinaId
    );
    const intervalosCobertura = analiseCpu.intervalos(capturasCobertura, maquinaId, {
        normalizada: true,
        inicio: +janela.inicio,
        fim: +janela.fim
    });
    const pares = paresBrutos.filter(dentroDaJanela).map(row => ({
        ...row, processos_ativos: numero(row.processos_ativos), uso_memoria: numero(row.uso_memoria)
    })).filter(row => row.processos_ativos !== null && row.uso_memoria !== null)
        .sort((a, b) => new Date(a.data_hora) - new Date(b.data_hora));
    const ramDataValida = ramBruta && Number.isFinite(new Date(ramBruta.data_hora).getTime())
        && new Date(ramBruta.data_hora) <= janela.fim;
    const ramTotalCandidato = ramDataValida ? numero(ramBruta.valor) : null;
    const ramTotalGb = ramTotalCandidato !== null && ramTotalCandidato > 0 ? ramTotalCandidato : null;
    const ultimoPar = pares.at(-1) || null;
    const metricas = {
        usoAtual: ultimoPar ? ultimoPar.uso_memoria : null,
        processosAtivos: ultimoPar ? ultimoPar.processos_ativos : null,
        ramTotalGb,
        p95: calculos.calcularPercentil95(uso),
        dataHoraAtual: ultimoPar ? ultimoPar.data_hora : null
    };
    const regressao = calculos.calcularRegressao(pares);
    const indicadores = calculos.calcularIndicadores(metricas, limites.alerta, regressao, cotacao);
    const financeiro = indicadores.financeiro;
    const analise = indicadores.analise;
    const usoProjetado = metricas.p95 !== null && ramTotalGb ? metricas.p95 * ramTotalGb / 100 : null;
    const diagnostics = [{
        classification: 'Dimensionamento de RAM',
        severity: analise.recomendacao.classificacao === 'proximo-limite' ? 'critical'
            : analise.recomendacao.classificacao === 'insuficiente' ? 'warning'
                : analise.recomendacao.classificacao === 'superdimensionado' ? 'info' : 'success',
        text: `${analise.recomendacao.titulo}. ${descricaoRecomendacaoSemRegressao(analise.recomendacao.descricao)}`
    }];
    if (cotacao.fallback) diagnostics.push({ classification: 'Referência financeira', severity: 'warning', text: 'A cotação PTAX não estava disponível; foi aplicada a taxa padrão de contingência já configurada no sistema.' });
    const limitations = [
        'P95 calculado sobre todas as capturas válidas de uso de RAM no período; a regressão usa somente pares válidos de processos e uso de RAM.',
        'A cobertura indica presença de capturas no período; a cadência esperada do coletor não está disponível para estimar lacunas com precisão.',
        'Custos e economias são estimativas proporcionais de referência e não representam cobrança oficial da AWS.'
    ];
    if (uso.length > MAX_PONTOS_GRAFICO) limitations.push(`O gráfico histórico foi resumido em até ${MAX_PONTOS_GRAFICO} intervalos por médias; P95 e indicadores foram calculados com todas as capturas válidas.`);
    if (ramTotalGb === null) limitations.push('Capacidade total não disponível na referência temporal solicitada.');
    if (limites.alerta == null) limitations.push('Limite de alerta não configurado; diagnóstico de risco e cálculos dependentes do limite ficam indisponíveis.');
    if (limites.critico == null) limitations.push('Limite crítico não configurado.');
    if (pares.length < 2) limitations.push('Há menos de dois pares válidos no período; regressão e métricas dependentes podem estar indisponíveis.');
    const passoAmostra = Math.max(1, Math.ceil(uso.length / MAX_PONTOS_GRAFICO));
    const amostraUso = uso.length > MAX_PONTOS_GRAFICO
        ? Array.from({ length: Math.ceil(uso.length / passoAmostra) }, (_, indice) => {
            const grupo = uso.slice(indice * passoAmostra, (indice + 1) * passoAmostra);
            return { data_hora: grupo[grupo.length - 1].data_hora, valor: grupo.reduce((soma, row) => soma + row.valor, 0) / grupo.length };
        })
        : uso;
    const labels = amostraUso.map(row => iso(row.data_hora));
    const charts = labels.length ? [{
        id: 'memory-history', title: 'Histórico de utilização da memória RAM', kind: 'line', labels,
        series: [
            { id: 'ram-usage', label: 'Uso de RAM', unit: '%', values: amostraUso.map(row => row.valor) }
        ]
    }] : [];
    const cenarios = financeiro.cenariosCapacidade && financeiro.cenariosCapacidade.linhas || [];
    const tables = [];
    if (cenarios.length) tables.push({
        id: 'memory-capacity-scenarios', title: 'Cenários de capacidade comercial',
        columns: [
            { key: 'capacity', label: 'Capacidade', value: null },
            { key: 'monthly_cost', label: 'Custo mensal estimado', value: null },
            { key: 'projected_usage', label: 'Uso projetado P95', value: null },
            { key: 'alert_margin', label: 'Margem até o alerta', value: null },
            { key: 'status', label: 'Status', value: null },
            { key: 'financial_impact', label: 'Impacto mensal', value: null }
        ],
        rows: cenarios.map(item => [
            `${item.capacidadeGb} GB${item.planoAtual ? ' (atual)' : ''}${item.planoRecomendado ? ' (recomendado)' : ''}`,
            item.custoMensal == null ? 'Indisponível' : brl(item.custoMensal),
            item.usoProjetadoPercentual == null ? 'Indisponível' : pct(item.usoProjetadoPercentual),
            item.margemPercentual == null ? 'Indisponível' : `${pct(item.margemPercentual)} (${item.margemGb.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} GB)`,
            item.statusLabel || item.codigoStatus,
            item.diferencaMensal == null ? 'Indisponível' : `${item.diferencaMensal > 0 ? '+ ' : ''}${brl(item.diferencaMensal)}`
        ])
    });
    const summary = `${analise.recomendacao.titulo}. Uso atual ${pct(metricas.usoAtual)}, P95 ${pct(metricas.p95)}${ramTotalGb === null ? '' : ` em ${ramTotalGb.toLocaleString('pt-BR')} GB instalados`}.`;
    const payload = {
        contractVersion: '1.0', report: { type: 'memory-efficiency', title: 'Eficiência e Dimensionamento de Memória RAM', subtitle: 'RELATÓRIO OPERACIONAL DE MEMÓRIA' },
        company: { id: Number(emissor.empresaId), name: emissor.empresaNome }, issuedBy: { id: Number(emissor.id), name: emissor.nome }, issuedAt: isoSaoPaulo(solicitadoEm),
        scope: { machines: [{ id: maquinaId, hostname: maquina.hostname }], filters: [
            { key: 'period', label: 'Período', value: janela.periodo }, { key: 'machine_id', label: 'Máquina', value: maquinaId }, { key: 'reference_at', label: 'Referência', value: iso(janela.fim) }
        ] },
        period: { start: iso(janela.inicio), end: iso(janela.fim) },
        dataCoverage: {
            captureCount: capturasCobertura.length,
            expectedCaptureCount: Math.ceil((+janela.fim - +janela.inicio) / analiseCpu.PADRAO.frequenciaEsperadaMs),
            ratio: intervalosCobertura.coberturaPeriodo,
            gaps: intervalosCobertura.lacunas
        }, executiveSummary: summary,
        indicators: [
            linhaIndicador('current_usage', 'Uso atual de RAM', metricas.usoAtual, '%'),
            linhaIndicador('p95', 'Percentil 95 (P95)', metricas.p95, '%'),
            linhaIndicador('ram_total', 'RAM total instalada', ramTotalGb, 'GB'),
            linhaIndicador('active_processes', 'Processos ativos', metricas.processosAtivos, 'processos'),
            linhaIndicador('monthly_waste', 'Desperdício mensal estimado', metricas.p95 === null || ramTotalGb === null || limites.alerta == null ? null : financeiro.desperdicioMensal, 'BRL'),
            linhaIndicador('idle_ram', 'RAM ociosa estimada pelo P95', financeiro.ramOciosaGb, 'GB'),
            linhaIndicador('memory_per_process', 'Consumo estimado por processo', analise.custoPorProcesso.mb, 'MB'),
            linhaIndicador('idle_capacity', 'Capacidade ociosa pelo P95', analise.capacidadeOciosa.percentual, '%'),
            linhaIndicador('process_margin', 'Margem estimada de processos', analise.margemProcessos.quantidade, 'processos'),
            linhaIndicador('usd_brl', 'Cotação USD/BRL utilizada', financeiro.cotacaoUsdBrl, 'BRL/USD')
        ],
        diagnostics, recommendations: [{ classification: analise.recomendacao.titulo, severity: diagnostics[0].severity, text: descricaoRecomendacaoSemRegressao(analise.recomendacao.descricao) }],
        ...(charts.length ? { charts } : {}), ...(tables.length ? { tables } : {}), limitations,
        extensions: { 'aeroguard.memory': { effectiveConsumptionGb: usoProjetado === null ? null : arredondar(usoProjetado), financialReference: financeiro.nota } }
    };
    validateReportPayload(payload);
    return payload;
}

function descricaoRecomendacaoSemRegressao(descricao) {
    return String(descricao || '').replace(/ A regressão linear está indisponível; a recomendação considera o P95, a capacidade e o limite de alerta\.$/, '')
        .replace(/ A regressão não indica aumento positivo de uso por processo \(inclinação [^)]+\)\.$/, '')
        .replace(/ A inclinação observada é [^.]+\.$/, '');
}

module.exports = { montar };
