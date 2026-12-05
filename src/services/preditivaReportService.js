const { validateReportPayload } = require('./reportPdfService');

const COMPONENTES = ['Memória', 'CPU', 'Disco'];
const ESTADOS_LABEL = {
    RISCO_ALTO: 'Risco alto',
    ATENCAO: 'Atenção',
    SAUDAVEL: 'Saudável',
    CALIBRANDO: 'Calibrando',
    SEM_SINAL: 'Sem sinal'
};
const iso = value => new Date(value).toISOString();
const num = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const pct = value => (num(value) === null ? '—' : `${num(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
const invalid = message => Object.assign(new Error(message), { code: 'INVALID_REPORT_FILTER' });

function parseTimestampIso(raw) {
    if (!raw) return null;
    const str = String(raw).trim();
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str) ? str.replace(' ', 'T') + (str.length === 16 ? ':00Z' : 'Z') : str;
    const d = new Date(normalized);
    return Number.isFinite(+d) ? d.toISOString() : null;
}

function filtros(query = {}, body = {}, now = new Date()) {
    const rawComp = body?.componente ?? query?.componente ?? 'TODOS';
    if (typeof rawComp !== 'string' || (rawComp !== 'TODOS' && !COMPONENTES.includes(rawComp))) {
        throw invalid('Componente inválido.');
    }
    const rawFrota = body?.incluirFrota ?? query?.incluirFrota;
    let incluirFrota = true;
    if (rawFrota !== undefined) {
        if (typeof rawFrota === 'boolean') incluirFrota = rawFrota;
        else if (rawFrota === 'true' || rawFrota === 'false') incluirFrota = rawFrota === 'true';
        else throw invalid('Opção incluirFrota inválida.');
    }
    const ref = body?.referencia ?? query?.referencia;
    if (ref !== undefined && (typeof ref !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(ref))) {
        throw invalid('Referência inválida.');
    }
    const fim = ref === undefined ? now : new Date(ref);
    if (!Number.isFinite(+fim) || +fim > +now) throw invalid('Referência inválida ou futura.');
    const inicio = new Date(+fim - 3 * 3600000);
    return { componente: rawComp, incluirFrota, fim, inicio };
}

const PRIORIDADE_ESTADO = { RISCO_ALTO: 0, ATENCAO: 1, SEM_SINAL: 2, CALIBRANDO: 3, SAUDAVEL: 4 };
const PRIORIDADE_SEV = { critical: 0, warning: 1, info: 2, success: 3 };
const TAG_SEV = { critical: '[CRÍTICO]', warning: '[ATENÇÃO]', info: '[INFORMATIVO]', success: '[ESTÁVEL]' };

function severidade(estado) {
    if (estado === 'RISCO_ALTO') return 'critical';
    if (estado === 'ATENCAO' || estado === 'SEM_SINAL') return 'warning';
    if (estado === 'SAUDAVEL') return 'success';
    return 'info';
}

function ordenarComponentes(lista, recursos) {
    return [...lista].sort((a, b) => {
        const ra = recursos[a] || {}, rb = recursos[b] || {};
        const pa = PRIORIDADE_ESTADO[ra.estado] ?? 5, pb = PRIORIDADE_ESTADO[rb.estado] ?? 5;
        if (pa !== pb) return pa - pb;
        return (num(rb.uso_atual) ?? -1) - (num(ra.uso_atual) ?? -1);
    });
}

function chaveIndicador(base, estado, valor, limCrit, limAtencao, invertido = false) {
    if (estado === 'RISCO_ALTO') return `${base}_critical`;
    if (estado === 'ATENCAO') return `${base}_attention`;
    if (valor !== null) {
        if (invertido ? valor <= limCrit : valor >= limCrit) return `${base}_critical`;
        if (invertido ? valor <= limAtencao : valor >= limAtencao) return `${base}_attention`;
    }
    return base;
}

function recomendacao(selecionada) {
    if (!selecionada) return { classification: 'P2 — Telemetria', severity: 'warning', text: 'Verifique a telemetria da máquina para habilitar previsões de capacidade.' };
    switch (selecionada.estado) {
        case 'RISCO_ALTO':
            return {
                classification: 'P1 — Ação imediata',
                severity: 'critical',
                text: `Atue imediatamente em ${selecionada.componente_principal || 'recurso crítico'}: identifique processos consumidores e execute mitigação ou escalonamento.`
            };
        case 'ATENCAO':
            return {
                classification: 'P2 — Ação preventiva',
                severity: 'warning',
                text: `Monitore a tendência de ${selecionada.componente_principal || 'uso'} nas próximas horas e prepare janela preventiva caso o ritmo se mantenha.`
            };
        case 'SAUDAVEL':
            return {
                classification: 'P3 — Acompanhamento',
                severity: 'success',
                text: 'Operação dentro da margem prevista; mantenha o acompanhamento periódico da capacidade.'
            };
        case 'CALIBRANDO':
            return {
                classification: 'P3 — Calibração',
                severity: 'info',
                text: 'Aguarde acúmulo mínimo de telemetria para consolidar a taxa de crescimento.'
            };
        default:
            return {
                classification: 'P2 — Conectividade',
                severity: 'warning',
                text: 'Verifique conectividade do agente de coleta antes de tomar decisões de capacidade.'
            };
    }
}

function graficoComponente(comp, serieComp = [], projComp = []) {
    const hist = serieComp
        .map(p => ({ t: parseTimestampIso(p.minuto), v: num(p.valor) }))
        .filter(p => p.t && p.v !== null);
    const proj = projComp
        .map(p => ({ t: parseTimestampIso(p.minuto), v: num(p.valor) }))
        .filter(p => p.t && p.v !== null);
    if (!hist.length && !proj.length) return null;

    const labels = [...hist.map(p => p.t), ...proj.map(p => p.t)];
    const obsValues = [...hist.map(p => p.v), ...proj.map(() => null)];
    const projValues = hist.map((_, i) => (i === hist.length - 1 && proj.length ? hist[i].v : null)).concat(proj.map(p => p.v));
    const limitValues = labels.map(() => 80);

    return {
        id: `predictive-${comp.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')}`,
        title: `${comp} — Uso recente e projeção (+2h)`,
        kind: 'line',
        labels,
        series: [
            { id: 'observed', label: 'Uso observado', unit: '%', values: obsValues },
            { id: 'projection', label: 'Projeção (+2h)', unit: '%', values: projValues },
            { id: 'threshold', label: 'Limite de alerta (80%)', unit: '%', values: limitValues }
        ]
    };
}

function montar(ctx) {
    const { inicio, fim, maquina, selecionada, ranking = [], series = {}, projecoes = {}, componente, incluirFrota, company, issuedBy } = ctx;
    const compsSelecionados = componente === 'TODOS' ? COMPONENTES : [componente];
    const recursos = selecionada?.recursos || {};
    const exp = selecionada?.exposicao_24h || { minutos_em_risco: 0, pico_24h: null };
    const estado = selecionada?.estado || 'SEM_SINAL';
    const sev = severidade(estado);

    const captureCount = compsSelecionados.reduce((acc, c) => acc + (Array.isArray(series[c]) ? series[c].length : 0), 0);
    const expectedCaptureCount = Math.max(captureCount, compsSelecionados.length * 180);
    const ratio = expectedCaptureCount > 0 ? Math.min(1, captureCount / expectedCaptureCount) : 0;

    const compPrincipal = selecionada?.componente_principal || null;
    const recursoPrincipal = compPrincipal ? recursos[compPrincipal] : null;
    const etaMin = num(selecionada?.minutos_restantes);
    const expMin = num(exp.minutos_em_risco) ?? 0;
    const pico24h = num(exp.pico_24h);
    const compsOrdenados = ordenarComponentes(compsSelecionados, recursos);
    const todosOrdenados = ordenarComponentes(COMPONENTES, recursos);

    const summary = selecionada
        ? `Status ${ESTADOS_LABEL[estado] || estado} em ${maquina.hostname}. `
          + (compPrincipal ? `Recurso em destaque: ${compPrincipal} (${pct(recursoPrincipal?.uso_atual)}). ` : '')
          + (etaMin !== null ? `Prazo estimado para 80%: ${etaMin} min. ` : '')
          + `Exposição nas últimas 24h: ${expMin} min.`
        : `Sem telemetria preditiva disponível para ${maquina.hostname} na janela analisada.`;

    const taxaPrincipal = num(recursoPrincipal?.taxa_hora);
    const margemPrincipal = num(recursoPrincipal?.margem_limite);
    const detalheGargalo = compPrincipal && recursoPrincipal
        ? `${compPrincipal} em ${pct(recursoPrincipal.uso_atual)}`
          + (taxaPrincipal !== null ? `, variação de ${taxaPrincipal >= 0 ? '+' : ''}${taxaPrincipal.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} %/h` : '')
          + (margemPrincipal !== null ? `, margem de ${margemPrincipal.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% frente ao limite de 80%` : '')
          + (etaMin !== null ? (etaMin === 0 ? ' (limite já ultrapassado).' : ` (prazo estimado: ${etaMin} min).`) : '.')
        : `Sem recurso dominante identificado na janela analisada para ${maquina.hostname}.`;

    const sevExp = expMin >= 60 ? 'critical' : expMin >= 15 ? 'warning' : 'info';
    const diagnostics = [
        {
            classification: `${TAG_SEV[sev]} Gargalo principal (${compPrincipal || 'Geral'})`,
            severity: sev,
            text: detalheGargalo
        },
        {
            classification: `${TAG_SEV[sevExp]} Exposição ao risco (24h)`,
            severity: sevExp,
            text: `Tempo acima de 80% nas últimas 24h: ${expMin} min`
                + (pico24h !== null ? ` (pico de ${pct(pico24h)}).` : '.')
        }
    ].sort((a, b) => (PRIORIDADE_SEV[a.severity] ?? 9) - (PRIORIDADE_SEV[b.severity] ?? 9));

    const charts = compsOrdenados
        .map(c => graficoComponente(c, series[c], projecoes[c]))
        .filter(Boolean);

    const tables = [
        {
            id: 'predictive-resources',
            title: 'Resumo preditivo por recurso',
            columns: [
                { key: 'component', label: 'Recurso', value: null },
                { key: 'state', label: 'Estado', value: null },
                { key: 'usage', label: 'Uso atual (%)', value: null },
                { key: 'rate', label: 'Taxa (%/h)', value: null },
                { key: 'eta', label: 'Prazo p/ 80% (min)', value: null },
                { key: 'margin', label: 'Margem (%)', value: null }
            ],
            rows: todosOrdenados.map(c => {
                const r = recursos[c] || {};
                return [
                    c,
                    ESTADOS_LABEL[r.estado] || r.estado || 'Sem dados',
                    num(r.uso_atual),
                    num(r.taxa_hora),
                    num(r.minutos_restantes),
                    num(r.margem_limite)
                ];
            })
        }
    ];

    if (incluirFrota && ranking.length) {
        tables.push({
            id: 'predictive-fleet-ranking',
            title: 'Previsão da frota (+2h)',
            columns: [
                { key: 'hostname', label: 'Servidor', value: null },
                { key: 'state', label: 'Estado', value: null },
                { key: 'component', label: 'Recurso principal', value: null },
                { key: 'eta', label: 'Prazo (min)', value: null },
                { key: 'exposure', label: 'Exposição 24h (min)', value: null }
            ],
            rows: ranking.slice(0, 50).map(item => [
                item.hostname,
                ESTADOS_LABEL[item.estado] || item.estado || 'Sem dados',
                item.componente_principal || '—',
                num(item.minutos_restantes),
                num(item.exposicao_24h?.minutos_em_risco) ?? 0
            ])
        });
    }

    const limitations = [
        'Horários apresentados em UTC.',
        'Projeção de +2h baseada em tendência linear recente; picos abruptos não são antecipados.',
        incluirFrota ? 'Ranking comparativo da frota incluído neste relatório.' : 'Ranking da frota omitido conforme filtro selecionado.'
    ];
    if (!charts.length) limitations.push('Sem série temporal recente suficiente para renderizar gráficos de tendência.');

    const payload = {
        contractVersion: '1.0',
        report: { type: 'predictive-analysis', title: 'Análise Preditiva' },
        company,
        issuedBy,
        issuedAt: iso(ctx.issuedAt || new Date()),
        scope: {
            machines: [maquina],
            filters: [
                { key: 'component', label: 'Componente', value: componente === 'TODOS' ? 'Todos (Memória, CPU e Disco)' : componente },
                { key: 'include_fleet', label: 'Ranking da frota', value: incluirFrota ? 'Incluído' : 'Omitido' },
                { key: 'reference_at', label: 'Referência', value: iso(fim) }
            ]
        },
        period: { start: iso(inicio), end: iso(fim) },
        dataCoverage: { captureCount, expectedCaptureCount, ratio, gaps: 0 },
        executiveSummary: summary,
        indicators: [
            { key: chaveIndicador('predictive.memory_current', recursos['Memória']?.estado, num(recursos['Memória']?.uso_atual), 80, 65), label: 'Memória atual', value: num(recursos['Memória']?.uso_atual), minimum: null, maximum: null, unit: '%' },
            { key: chaveIndicador('predictive.cpu_current', recursos.CPU?.estado, num(recursos.CPU?.uso_atual), 80, 65), label: 'CPU atual', value: num(recursos.CPU?.uso_atual), minimum: null, maximum: null, unit: '%' },
            { key: chaveIndicador('predictive.disk_current', recursos.Disco?.estado, num(recursos.Disco?.uso_atual), 80, 65), label: 'Disco atual', value: num(recursos.Disco?.uso_atual), minimum: null, maximum: null, unit: '%' },
            { key: chaveIndicador('predictive.eta_minutes', null, etaMin, 0, 60, true), label: 'Prazo estimado (80%)', value: etaMin, minimum: null, maximum: null, unit: 'min' },
            { key: chaveIndicador('predictive.exposure_24h', null, expMin, 60, 15), label: 'Exposição em risco (24h)', value: expMin, minimum: null, maximum: null, unit: 'min' },
            { key: chaveIndicador('predictive.peak_24h', null, pico24h, 80, 65), label: 'Pico nas últimas 24h', value: pico24h, minimum: null, maximum: null, unit: '%' }
        ],
        diagnostics,
        recommendations: [recomendacao(selecionada)],
        charts,
        tables,
        limitations,
        extensions: {
            'aeroguard.predictive': {
                state: estado,
                mainComponent: compPrincipal,
                includeFleet: incluirFrota,
                selectedComponent: componente
            }
        }
    };

    validateReportPayload(payload);
    return payload;
}

module.exports = { montar, filtros, COMPONENTES };
