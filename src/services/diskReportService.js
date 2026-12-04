const { validateReportPayload } = require('./reportPdfService');

function numberOrNull(value) {
    if (value == null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function iso(value) {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

function dailySeries(rows) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
    });
    const groups = new Map();
    for (const row of rows) {
        const date = new Date(row.data_hora);
        const value = numberOrNull(row.valor);
        if (!Number.isFinite(date.getTime()) || value === null) continue;
        const parts = Object.fromEntries(formatter.formatToParts(date)
            .filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
        const day = `${parts.year}-${parts.month}-${parts.day}`;
        const group = groups.get(day) || { day, sum: 0, count: 0 };
        group.sum += value;
        group.count += 1;
        groups.set(day, group);
    }
    return [...groups.values()].sort((a, b) => a.day.localeCompare(b.day)).map(group => ({
        day: group.day,
        x: Date.parse(`${group.day}T00:00:00Z`) / 86400000,
        date: `${group.day}T12:00:00.000Z`,
        value: group.sum / group.count
    }));
}

function forecast(series) {
    if (!series.length) return [];
    if (series.length < 2) return Array(10).fill(series[0].value);
    const meanX = series.reduce((sum, point) => sum + point.x, 0) / series.length;
    const meanY = series.reduce((sum, point) => sum + point.value, 0) / series.length;
    const denominator = series.reduce((sum, point) => sum + (point.x - meanX) ** 2, 0);
    const slope = denominator ? series.reduce((sum, point) => sum + (point.x - meanX) * (point.value - meanY), 0) / denominator : 0;
    const intercept = meanY - slope * meanX;
    const lastX = series.at(-1).x;
    return Array.from({ length: 10 }, (_, index) => Math.max(0, Math.min(100, slope * (lastX + index + 1) + intercept)));
}

function formatMb(folder) {
    const factors = { B: 1 / 1048576, KB: 1 / 1024, KIB: 1 / 1024, MB: 1, MIB: 1, GB: 1024, GIB: 1024 };
    const unit = String(folder.unidade || 'MB').toUpperCase();
    const mb = numberOrNull(folder.valor);
    return mb === null ? '—' : `${(mb * (factors[unit] || 1)).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} MB`;
}

function montar({ empresa, emissor, maquina, resumo, transferencias, serie, pastas, inicio, fim }) {
    const days = dailySeries(serie);
    const free = resumo.find(item => item.tipo === 'Disco Livre');
    const cache = resumo.find(item => item.tipo === 'Cache');
    const read = transferencias.find(item => item.descricao === 'Leitura');
    const write = transferencias.find(item => item.descricao === 'Escrita');
    const currentUsage = days.length ? days.at(-1).value : null;
    const freeValue = numberOrNull(free?.valor);
    const estimatedTotal = freeValue !== null && currentUsage !== null && currentUsage < 100
        ? freeValue / (1 - currentUsage / 100)
        : null;
    const report = {
        contractVersion: '1.0',
        report: { type: 'disk-analysis', title: 'Análise de Disco', subtitle: 'Uso, espaço, transferência e ocupação de pastas' },
        company: { id: Number(empresa.id), name: empresa.name },
        issuedBy: { id: Number(emissor.id), name: emissor.name },
        issuedAt: iso(new Date()),
        scope: { machines: [{ id: Number(maquina.id), hostname: maquina.hostname }], filters: [
            { key: 'period', label: 'Período', value: '30 dias' },
            { key: 'machine_id', label: 'Máquina', value: Number(maquina.id) },
            { key: 'reference_at', label: 'Referência', value: iso(fim) }
        ] },
        period: { start: iso(inicio), end: iso(fim) },
        dataCoverage: { captureCount: serie.length, expectedCaptureCount: 30, ratio: Math.min(days.length / 30, 1), gaps: Math.max(0, 30 - days.length) },
        executiveSummary: days.length
            ? `A média diária mais recente de uso do disco em ${maquina.hostname} foi ${days.at(-1).value.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%.`
            : `Não há capturas de uso do disco para ${maquina.hostname} no período selecionado.`,
        indicators: [
            { key: 'disk.free', label: 'Espaço livre', value: freeValue, unit: free?.unidade || 'unidade não informada' },
            { key: 'disk.total-estimated', label: 'Espaço total estimado', value: estimatedTotal, unit: free?.unidade || 'unidade não informada' },
            { key: 'disk.cache', label: 'Cache em disco', value: numberOrNull(cache?.valor), unit: cache?.unidade || 'unidade não informada' },
            { key: 'disk.read-rate', label: 'Taxa de leitura', value: numberOrNull(read?.valor), unit: read?.unidade || 'MiB/s' },
            { key: 'disk.write-rate', label: 'Taxa de escrita', value: numberOrNull(write?.valor), unit: write?.unidade || 'MiB/s' },
            { key: 'disk.usage', label: 'Uso médio diário mais recente', value: currentUsage, unit: '%' }
        ],
        diagnostics: [],
        recommendations: [{ classification: 'Acompanhamento', severity: 'info', text: 'A previsão linear é uma estimativa baseada nas médias diárias disponíveis e pode variar conforme a carga real do servidor.' }],
        limitations: days.length < 2 ? ['Há menos de dois dias com capturas; a previsão linear tem base histórica limitada.'] : [],
        tables: [{ id: 'disk-folders', title: 'Pastas mais utilizadas', columns: [
            { key: 'position', label: 'Posição', value: null },
            { key: 'folder', label: 'Pasta', value: null },
            { key: 'size-mb', label: 'Tamanho (MB)', value: null }
        ], rows: pastas.slice(0, 5).map((folder, index) => [index + 1, folder.descricao || 'Pasta sem nome', formatMb(folder)]) }]
    };

    if (days.length) {
        const labels = days.map(point => point.date);
        const actual = days.map(point => point.value);
        const projected = Array(Math.max(0, days.length - 1)).fill(null);
        projected.push(days.at(-1).value, ...forecast(days));
        for (let index = 1; index <= 10; index += 1) {
            const future = new Date(`${days.at(-1).day}T12:00:00.000Z`);
            future.setUTCDate(future.getUTCDate() + index);
            labels.push(future.toISOString());
            actual.push(null);
        }
        report.charts = [{ id: 'disk-usage-forecast', title: 'Uso real e previsão de disco', kind: 'line', labels, series: [
            { id: 'actual', label: 'Uso real (média diária)', unit: '%', values: actual },
            { id: 'forecast', label: 'Previsão linear (próximos 10 dias)', unit: '%', values: projected }
        ] }];
    }

    validateReportPayload(report);
    return report;
}

module.exports = { montar };
