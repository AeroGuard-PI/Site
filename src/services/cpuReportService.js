const cpu = require('../../public/js/cpu-analysis');
const { validateReportPayload } = require('./reportPdfService');
const periods = { '1h': 1, '6h': 6, '24h': 24, '7d': 168 };
const iso = value => new Date(value).toISOString();
const pct = value => value == null ? '—' : `${value.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
function invalid(message) { return Object.assign(new Error(message), { code: 'INVALID_REPORT_FILTER' }); }
function filtros(query, now = new Date()) {
    const periodo = query.periodo ?? '6h';
    if (typeof periodo !== 'string' || !Object.hasOwn(periods, periodo)) throw invalid('Período inválido.');
    const ref = query.referencia;
    if (ref !== undefined && (typeof ref !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(ref))) throw invalid('Referência inválida.');
    const fim = ref === undefined ? now : new Date(ref);
    if (!Number.isFinite(+fim) || +fim > +now) throw invalid('Referência inválida ou futura.');
    const janela = periods[periodo] * 3600000;
    return { periodo, fim, inicio: new Date(+fim - janela), anteriorInicio: new Date(+fim - 2 * janela) };
}
function limites(rows) {
    const get = term => { const v = rows.find(r => String(r.nivel_alerta).toUpperCase().includes(term))?.limite; return v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v); };
    return { alerta: get('ALERTA'), critico: get('CR') };
}
// Grade temporal regular: no máximo 240 pontos, sem ligar lacunas de coleta.
function historico(s, dados, inicio, fim, lim, validos) {
    const n = Math.min(240, Math.ceil((fim - inicio) / cpu.PADRAO.frequenciaEsperadaMs));
    const passo = (fim - inicio) / n, buckets = Array.from({ length: n }, () => []), gaps = new Set();
    const idx = t => Math.max(0, Math.min(n - 1, Math.floor((t - inicio) / passo)));
    s.forEach((item, i) => {
        const t = +new Date(item.data_hora); buckets[idx(t)].push(Number(item.valor));
        if (i && t - +new Date(s[i-1].data_hora) > dados.limiteLacuna) {
            for (let j = idx(+new Date(s[i-1].data_hora)); j <= idx(t); j++) gaps.add(j);
        }
    });
    const values = buckets.map((b, i) => gaps.has(i) ? null : cpu.median(b));
    return { id: 'cpu-history', title: 'Histórico de utilização (medianas por intervalo)', kind: 'line', labels: buckets.map((_, i) => iso(+inicio + i * passo)), series: [
        { id: 'utilization', label: 'Utilização', unit: '%', values },
        ...(validos ? [{ id: 'attention', label: 'Limite de atenção', unit: '%', values: values.map(() => lim.alerta) }, { id: 'critical', label: 'Limite crítico', unit: '%', values: values.map(() => lim.critico) }] : [])
    ] };
}
function recomendacao(g) {
    if (!g.configuracaoSuficiente) return 'Configure limites válidos de atenção e criticidade.';
    if (!g.confiavel) return 'Verifique a continuidade da coleta antes de concluir sobre capacidade.';
    const c = g.comportamento;
    if (c === 'Pico isolado') return 'Acompanhe o comportamento; um pico isolado não justifica redimensionamento.';
    if (c === 'Episódio pontual de sobrecarga crítica') return 'Investigue a causa do episódio crítico e acompanhe novas ocorrências antes de redimensionar a capacidade.';
    if (c === 'Episódio pontual de sobrecarga em atenção') return 'Investigue a carga associada ao episódio e acompanhe se o padrão se repete.';
    if (c.includes('sustentada crítica')) return 'Priorize a otimização das aplicações e avalie capacidade com base na recorrência e duração observadas.';
    if (c.includes('sustentada') || ['Sobrecarga recorrente', 'Sobrecarga intermitente'].includes(c)) return 'Investigue a carga nos horários recorrentes e planeje uma revisão de capacidade.';
    return 'Mantenha o acompanhamento periódico da utilização.';
}
function validarArquivamento(body) {
    if (!body || !Array.isArray(body.archivedCaptureIds) || body.archivedCaptureIds.length > 1000 || body.archivedCaptureIds.some(id => typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id))) throw invalid('Registros de arquivamento inválidos.');
    return new Set(body.archivedCaptureIds);
}
function montar(ctx) {
    const { inicio, fim, maquina, company, issuedBy, periodo } = ctx;
    const janela = fim - inicio, lim = ctx.limites;
    const recortar = (serie, a, b) => cpu.normalizar(serie, maquina.id).filter(x => +new Date(x.data_hora) >= +a && +new Date(x.data_hora) < +b);
    const s = recortar(ctx.serie, inicio, fim), ant = recortar(ctx.anterior, +inicio - janela, inicio);
    const opt = { normalizada: true, inicio: +inicio, fim: +fim };
    const d = cpu.intervalos(s, maquina.id, opt), e = cpu.episodios(s, lim, maquina.id, opt);
    const g = cpu.diagnostico(d, cpu.intervalos(ant, maquina.id, { ...opt, inicio: +inicio - janela, fim: +inicio }), e);
    const x = cpu.extremos(s), sust = cpu.sustentada(s, maquina.id, opt), dist = cpu.distribuicao(d, lim);
    const observado = d.observado > 0 && e.configuracaoSuficiente;
    const at = observado ? e.atencao : null, cr = observado ? e.criticidade : null;
    const med = cpu.median(s.map(z => z.valor));
    const severity = !g.confiavel ? 'warning' : g.comportamento === 'Operação normal' ? 'success' : g.comportamento.includes('sustentada crítica') ? 'critical' : 'warning';
    const limitations = ['Horários apresentados em UTC.', ctx.archivedCaptureIds === undefined ? 'Arquivamento local não informado nesta exportação.' : 'Arquivamento informado pelo navegador; não altera os resultados analíticos.'];
    if (g.limitacaoDados) limitations.push(g.limitacaoDados);
    if (!e.configuracaoSuficiente) limitations.push('Limites ausentes ou inválidos; sobrecarga não calculada.');
    if (!d.observado) limitations.push('Sem intervalos consecutivos válidos; distribuição e durações indisponíveis.');
    if (!sust) limitations.push('Sem janela válida de cinco minutos para carga sustentada.');
    const charts = [];
    if (s.length) { charts.push(historico(s, d, inicio, fim, lim, e.configuracaoSuficiente)); limitations.push('Histórico visual resumido em até 240 intervalos temporais; intervalos que contêm lacunas são omitidos. Indicadores e episódios usam todas as capturas válidas.'); }
    if (dist.total) charts.push({ id: 'cpu-distribution', title: 'Distribuição do tempo', kind: 'bar', labels: dist.bandas.map(b => `${b.inicio}–${b.fim}%`), series: [{ id: 'observed_time', label: 'Tempo observado', unit: '%', values: dist.bandas.map(b => b.ms * 100 / dist.total) }] });
    if (observado) charts.push({ id: 'cpu-overload-share', title: 'Sobrecarga por criticidade', kind: 'circular', unit: 'ms', segments: [{ id: 'attention', label: 'Atenção', value: at }, { id: 'critical', label: 'Criticidade', value: cr }] });
    if (e.lista.length > 1000) throw Object.assign(new Error('Mais de 1000 episódios; selecione um período menor.'), { code: 'REPORT_TOO_MANY_EPISODES' });
    const summary = g.confiavel ? `${g.comportamento}. Mediana de ${pct(med)} e pico de ${pct(x.maximo)}.` : `Avaliação global indisponível: ${g.limitacaoDados || g.comportamento}.`;
    const diagnostics = [{ classification: 'Padrão de comportamento', severity, text: summary + (g.comparacaoConfiavel ? ` Mediana anterior: ${pct(g.medianaAnterior)}; evolução: ${g.evolucao} (${g.diferenca.toLocaleString('pt-BR', {maximumFractionDigits:2})} p.p.).` : '') }];
    if (sust) diagnostics.push({ classification: 'Maior carga sustentada', severity: 'info', text: `Mediana de ${pct(sust.valor)} (mín. ${pct(sust.minimo)}; máx. ${pct(sust.maximo)}) em janela válida de cinco minutos (${sust.quantidade} capturas).` });
    const payload = { contractVersion: '1.0', report: { type: 'cpu-analysis', title: 'Análise de CPU' }, company, issuedBy, issuedAt: iso(ctx.issuedAt || new Date()), scope: { machines: [maquina], filters: [{ key: 'period', label: 'Período', value: periodo }, { key: 'machine_id', label: 'Máquina', value: maquina.id }, { key: 'reference_at', label: 'Referência', value: iso(fim) }] }, period: { start: iso(inicio), end: iso(fim) }, dataCoverage: { captureCount: s.length, expectedCaptureCount: Math.ceil(janela / cpu.PADRAO.frequenciaEsperadaMs), ratio: d.coberturaPeriodo, gaps: d.lacunas }, executiveSummary: summary,
        indicators: [ ['current','Utilização atual',s.length ? Number(s.at(-1).valor) : null,null,null,'%'], ['median','Mediana do período',med,x.minimo,x.maximo,'%'], ['peak','Pico máximo',x.maximo,null,null,'%'], ['sustained','Maior carga sustentada',sust?.valor,sust?.minimo,sust?.maximo,'%'], ['attention_duration','Tempo em atenção',at,null,null,'ms'], ['critical_duration','Tempo em criticidade',cr,null,null,'ms'], ['episodes','Episódios de sobrecarga',observado ? e.lista.length : null,null,null,'episódios'], ['longest_episode','Maior duração',observado ? e.maior : null,null,null,'ms'] ].map(([key,label,value,minimum,maximum,unit]) => ({ key: `cpu.${key}`, label, value: value ?? null, minimum: minimum ?? null, maximum: maximum ?? null, unit })),
        diagnostics, recommendations: [{ classification: 'Acompanhamento', severity, text: recomendacao(g) }], charts,
        tables: [{ id: 'cpu-thresholds', title: 'Limites configurados', columns: [{ key: 'level', label: 'Nível', value: null }, { key: 'limit', label: 'Limite (%)', value: null }], rows: [['Atenção',lim.alerta],['Crítico',lim.critico]] }],
        history: e.lista.map((z,n) => ({ id: `episode-${n+1}`, start: iso(z.inicio), end: iso(z.fim), classification: z.classificacao + (z.emAndamento ? ' (em andamento)' : ''), archived: ctx.archivedCaptureIds === undefined ? null : z.capturas.some(id => ctx.archivedCaptureIds.has(String(id))), values: [{key:'peak',label:'Pico',value:z.pico},{key:'duration_ms',label:'Duração',value:z.duracao},{key:'attention_ms',label:'Atenção',value:z.duracaoAtencao},{key:'critical_ms',label:'Criticidade',value:z.duracaoCriticidade}] })), limitations, extensions: { 'aeroguard.cpu': { alertThreshold: lim.alerta, criticalThreshold: lim.critico } } };
    validateReportPayload(payload);
    return payload;
}
module.exports = { montar, filtros, limites, validarArquivamento };
