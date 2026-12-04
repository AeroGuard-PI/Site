(() => {
  "use strict";

  const empresaId = sessionStorage.EMPRESA_ID;
  const machineSelect = document.querySelector("#machine-select");
  const exportButton = document.querySelector("#export-report");
  const reportDialog = document.querySelector("#report-dialog");
  const reportAction = document.querySelector("#download-report");
  const reportFeedback = document.querySelector("#report-feedback");
  const closeReportButtons = reportDialog.querySelectorAll("[data-close-report]");
  const reportDestinations = reportDialog.querySelectorAll('[name="disk-report-destination"]');
  const periodo = "30d";
  const feedback = document.querySelector("#disk-feedback");
  const machineTitle = document.querySelector("[data-machine-title]");
  const storageKey = `aeroguard.dashboard.maquina.${empresaId}`;
  let trendChart;
  let reportSnapshot = null;
  let reportBusy = false;
  const palette = { signal: "#00aeef", warning: "#f2b84b", grid: "rgba(184,194,204,.08)", ticks: "rgba(184,194,204,.7)" };
  const number = value => Number(value);
  const dateValue = value => new Date(value);
  const dateLabel = value => dateValue(`${value}T12:00:00Z`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  const dateTime = value => dateValue(value).toLocaleString("pt-BR");
  const dateAlert = value => new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(dateValue(value));
  const setText = (selector, value) => { document.querySelector(selector).textContent = value; };
  const chartOptions = { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { color: palette.ticks, autoSkip: false, minRotation: 0, maxRotation: 0, padding: 4, font: { size: 8 } } }, y: { min: 0, max: 100, grid: { color: palette.grid }, ticks: { stepSize: 10, color: palette.ticks, callback: value => `${value}%` } } } };

  async function requisicao(url, options) {
    const resposta = await fetch(url, options);
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok) throw new Error(dados.mensagem || "Não foi possível consultar os dados.");
    return dados;
  }

  function preencherResumo(dados) {
    const livre = dados.resumo.find(item => item.tipo === "Disco Livre");
    const cache = dados.resumo.find(item => item.tipo === "Cache");
    const leitura = (dados.transferencias || []).find(item => item.descricao === "Leitura");
    const escrita = (dados.transferencias || []).find(item => item.descricao === "Escrita");
    const usoAtual = dados.serie && dados.serie.length ? dados.serie[dados.serie.length - 1] : null;
    setText("#free-value", livre ? `${number(livre.valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ${livre.unidade}` : "—");
    setText("#free-info", livre ? `Atualizado em ${dateTime(livre.data_hora)}` : "Sem captura de espaço livre");
    const percentualLivre = usoAtual ? 1 - number(usoAtual.valor) / 100 : 0;
    const totalEstimado = livre && percentualLivre > 0 ? number(livre.valor) / percentualLivre : null;
    setText("#free-total", totalEstimado !== null && Number.isFinite(totalEstimado)
      ? `Total est.: ${totalEstimado.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ${livre.unidade}`
      : "Total est.: —");
    setText("#cache-value", cache ? `${number(cache.valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ${cache.unidade}` : "—");
    setText("#cache-info", cache ? `Atualizado em ${dateTime(cache.data_hora)}` : "Sem captura de cache neste sistema");
    const taxa = item => item ? `${number(item.valor).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} ${item.unidade}` : "—";
    setText("#transfer-value", `L ${taxa(leitura)} · E ${taxa(escrita)}`);
    const capturas = [leitura, escrita].filter(Boolean);
    setText("#transfer-info", capturas.length
      ? `L = leitura · E = escrita · Atualizado em ${dateTime(capturas.reduce((maisRecente, item) => dateValue(item.data_hora) > dateValue(maisRecente.data_hora) ? item : maisRecente).data_hora)}`
      : "Sem captura de transferência");
  }

  function regressao(serie) {
    const pontos = serie.map(item => ({ x: dateValue(item.data_hora).getTime() / 86400000, y: number(item.valor) })).filter(item => Number.isFinite(item.x) && Number.isFinite(item.y));
    if (pontos.length < 2) return null;
    const mediaX = pontos.reduce((soma, ponto) => soma + ponto.x, 0) / pontos.length;
    const mediaY = pontos.reduce((soma, ponto) => soma + ponto.y, 0) / pontos.length;
    const denominador = pontos.reduce((soma, ponto) => soma + (ponto.x - mediaX) ** 2, 0);
    if (!denominador) return null;
    const inclinacao = pontos.reduce((soma, ponto) => soma + (ponto.x - mediaX) * (ponto.y - mediaY), 0) / denominador;
    const intercepto = mediaY - inclinacao * mediaX;
    return dia => Math.max(0, Math.min(100, inclinacao * (dateValue(dia).getTime() / 86400000) + intercepto));
  }

  function agruparPorDia(serie) {
    const formatoDia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });
    const grupos = new Map();
    serie.forEach(item => {
      const instante = dateValue(item.data_hora);
      const valor = number(item.valor);
      if (!Number.isFinite(instante.getTime()) || !Number.isFinite(valor)) return;
      const partes = formatoDia.formatToParts(instante).reduce((resultado, parte) => {
        if (parte.type !== "literal") resultado[parte.type] = parte.value;
        return resultado;
      }, {});
      const dia = `${partes.year}-${partes.month}-${partes.day}`;
      const grupo = grupos.get(dia) || { dia, soma: 0, quantidade: 0 };
      grupo.soma += valor;
      grupo.quantidade += 1;
      grupos.set(dia, grupo);
    });
    return [...grupos.values()].sort((a, b) => a.dia.localeCompare(b.dia)).map(grupo => ({
      dia: grupo.dia,
      data_hora: Date.parse(`${grupo.dia}T00:00:00Z`),
      valor: grupo.soma / grupo.quantidade
    }));
  }

  function formatarMegabytes(pasta) {
    const unidade = String(pasta.unidade || "MB").toUpperCase();
    const valor = number(pasta.valor);
    const fatores = { B: 1 / (1024 ** 2), KB: 1 / 1024, KIB: 1 / 1024, MB: 1, MIB: 1, GB: 1024, GIB: 1024 };
    const megabytes = valor * (fatores[unidade] || 1);
    return `${megabytes.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} MB`;
  }

  function renderizarRankingPastas(pastas) {
    const lista = document.querySelector("#folder-ranking");
    lista.replaceChildren();
    const principais = pastas.slice(0, 5);
    if (!principais.length) {
      const vazio = document.createElement("li");
      vazio.className = "text-muted";
      vazio.textContent = "Sem capturas de pastas neste servidor.";
      lista.append(vazio);
      return;
    }
    principais.forEach((pasta, indice) => {
      const item = document.createElement("li");
      const posicao = document.createElement("span");
      const nome = document.createElement("span");
      const uso = document.createElement("span");
      posicao.className = "disk-folder-ranking__position";
      nome.className = "disk-folder-ranking__name";
      uso.className = "disk-folder-ranking__value";
      posicao.textContent = String(indice + 1);
      nome.textContent = pasta.descricao || "Pasta sem nome";
      uso.textContent = formatarMegabytes(pasta);
      item.append(posicao, nome, uso);
      lista.append(item);
    });
  }

  function desenharTendencia(serie) {
    if (trendChart) trendChart.destroy();
    const dadosAtuais = agruparPorDia(serie);
    const prever = regressao(dadosAtuais);
    const diasGrafico = dadosAtuais.map(item => item.dia);
    const previsao = Array(dadosAtuais.length).fill(null);
    let indiceUltimaCaptura = dadosAtuais.length - 1;
    while (indiceUltimaCaptura >= 0 && dadosAtuais[indiceUltimaCaptura].valor == null) indiceUltimaCaptura -= 1;
    if (indiceUltimaCaptura >= 0) {
      previsao[indiceUltimaCaptura] = number(dadosAtuais[indiceUltimaCaptura].valor);
      const ultimoDia = dateValue(`${dadosAtuais[indiceUltimaCaptura].dia}T00:00:00Z`);
      for (let dia = 1; dia <= 10; dia++) {
        const dataPrevista = new Date(ultimoDia.getTime() + dia * 86400000);
        const chaveDia = dataPrevista.toISOString().slice(0, 10);
        diasGrafico.push(chaveDia);
        previsao.push(prever ? prever(dataPrevista) : number(dadosAtuais[dadosAtuais.length - 1].valor));
      }
    }
    const dadosReais = dadosAtuais.map(item => number(item.valor)).concat(Array(Math.max(0, diasGrafico.length - dadosAtuais.length)).fill(null));
    setText("#trend-meta", `${dadosAtuais.length} dias · previsão de 10 dias`);
    trendChart = new Chart(document.querySelector("#trend-chart"), { type: "line", data: { labels: diasGrafico.map(dateLabel), datasets: [
      { label: "Uso real (passado)", data: dadosReais, borderColor: palette.signal, backgroundColor: "rgba(0,174,239,.24)", fill: "origin", pointRadius: 3, pointBackgroundColor: "#ffffff", pointBorderColor: palette.signal, pointBorderWidth: 2, borderWidth: 2, tension: .15, order: 1 },
      { label: "Previsão (próximos 10 dias)", data: previsao, borderColor: palette.warning, backgroundColor: palette.warning, pointRadius: 0, borderWidth: 2, borderDash: [6, 4], tension: 0, spanGaps: true, order: 0 }
    ] }, options: { ...chartOptions, plugins: { ...chartOptions.plugins, tooltip: { callbacks: { label: context => `${context.dataset.label}: ${number(context.parsed.y).toFixed(2)}%` } } } } });
  }

  function renderizarAlertas(alertas) {
    const lista = document.querySelector("#disk-alerts");
    lista.replaceChildren();
    if (!alertas.length) {
      lista.classList.add("text-muted");
      lista.textContent = "Nenhum alerta de disco neste período.";
      return;
    }
    lista.classList.remove("text-muted");
    alertas.forEach(alerta => {
      const item = document.createElement("li");
      item.className = "alert";
      item.innerHTML = `<span class="alert__icon alert__icon--warning" aria-hidden="true">!</span><div class="alert__text"><p class="truncate"></p><p class="mono-xs text-muted"></p></div><time class="alert__time"></time>`;
      item.querySelector(".truncate").textContent = `Disco: ${number(alerta.valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ${alerta.unidade}`;
      item.querySelector(".mono-xs").textContent = `${alerta.nivel_alerta} · Limite: ${alerta.limite}%`;
      item.querySelector("time").textContent = dateAlert(alerta.data_hora);
      lista.append(item);
    });
  }

  async function carregarDados() {
    const maquinaId = machineSelect.value;
    if (!maquinaId) return;
    exportButton.disabled = true;
    reportSnapshot = null;
    feedback.textContent = "Atualizando dados de disco...";
    try {
      const query = new URLSearchParams({ maquinaId, periodo });
      const dados = await requisicao(`/monitoramento/disco/${encodeURIComponent(empresaId)}?${query}`);
      const maquina = dados.maquinas.find(item => Number(item.id) === Number(maquinaId));
      machineTitle.textContent = maquina ? maquina.hostname : "Servidor selecionado";
      reportSnapshot = { maquina: Number(maquinaId), hostname: maquina ? maquina.hostname : "Servidor selecionado", referencia: new Date().toISOString() };
      exportButton.disabled = false;
      localStorage.setItem(storageKey, maquinaId);
      const resumo = dados.resumo || [];
      const serie = dados.serie || [];
      const pastas = dados.pastas || [];
      const alertas = dados.alertas || [];
      preencherResumo({ resumo, transferencias: dados.transferencias || [], serie, pastas, alertas });
      renderizarRankingPastas(pastas);
      desenharTendencia(serie);
      renderizarAlertas(alertas);
      document.querySelector("#alert-meta").textContent = `${alertas.length} alerta${alertas.length === 1 ? "" : "s"} · intervalo de 5 min`;
      const temDados = resumo.length || serie.length || pastas.length || alertas.length;
      feedback.textContent = temDados
        ? (serie.length ? `${serie.length} capturas de uso no período selecionado.` : "Há dados de disco, mas sem capturas de uso no período selecionado.")
        : "A máquina selecionada não possui capturas de disco disponíveis.";
    } catch (erro) { feedback.textContent = erro.message; exportButton.disabled = true; }
  }

  function sincronizarControlesRelatorio() {
    const enviarSlack = reportDialog.querySelector('[name="disk-report-destination"]:checked')?.value === "slack";
    reportAction.textContent = enviarSlack ? "Enviar pelo Slack" : "Baixar PDF";
    reportAction.disabled = reportBusy;
    closeReportButtons.forEach(button => { button.disabled = reportBusy; });
    reportDestinations.forEach(input => { input.disabled = reportBusy; });
  }

  function abrirRelatorio() {
    if (!reportSnapshot || reportBusy || exportButton.disabled) return;
    reportDialog.querySelector('[name="disk-report-destination"][value="download"]').checked = true;
    document.querySelector("#report-machine").textContent = reportSnapshot.hostname;
    document.querySelector("#report-reference").textContent = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" }).format(new Date(reportSnapshot.referencia));
    reportFeedback.textContent = "";
    sincronizarControlesRelatorio();
    reportDialog.showModal();
  }

  async function exportarRelatorio() {
    if (!reportSnapshot || reportBusy) return;
    const snapshot = reportSnapshot;
    const enviarSlack = reportDialog.querySelector('[name="disk-report-destination"]:checked')?.value === "slack";
    reportBusy = true;
    sincronizarControlesRelatorio();
    reportDialog.setAttribute("aria-busy", "true");
    reportFeedback.textContent = enviarSlack ? "Gerando e enviando PDF pelo Slack..." : "Gerando PDF...";
    try {
      const params = new URLSearchParams({ referencia: snapshot.referencia });
      const resposta = await fetch(`/relatorios/disco/${encodeURIComponent(snapshot.maquina)}${enviarSlack ? "/slack" : ""}?${params}`, {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({})
      });
      if (!resposta.ok) {
        const erro = await resposta.json().catch(() => ({}));
        throw new Error(erro.mensagem || "Não foi possível gerar o relatório.");
      }
      if (enviarSlack) {
        const dados = await resposta.json().catch(() => null);
        if (!dados || dados.mensagem !== "Relatório enviado pelo Slack.") throw new Error("Não foi possível confirmar o envio. Confira o canal Slack antes de tentar novamente.");
        reportFeedback.textContent = dados.mensagem;
        return;
      }
      if (!resposta.headers.get("content-type")?.includes("application/pdf")) throw new Error("Resposta inválida do servidor.");
      const url = URL.createObjectURL(await resposta.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "relatorio-disco.pdf";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      reportDialog.close();
    } catch (erro) {
      reportFeedback.textContent = enviarSlack && erro instanceof TypeError
        ? "Falha de comunicação. Confira o canal Slack antes de tentar novamente."
        : erro.message;
    } finally {
      reportBusy = false;
      sincronizarControlesRelatorio();
      reportDialog.removeAttribute("aria-busy");
    }
  }

  async function iniciar() {
    if (!empresaId) { feedback.textContent = "Faça login para consultar os dados de disco."; machineSelect.disabled = true; return; }
    try {
      const maquinas = await requisicao(`/maquinas/listar/${encodeURIComponent(empresaId)}`);
      machineSelect.replaceChildren(new Option("Selecione um servidor", ""));
      maquinas.forEach(maquina => machineSelect.add(new Option(maquina.hostname, maquina.id)));
      machineSelect.disabled = !maquinas.length;
      if (!maquinas.length) { machineTitle.textContent = "Nenhum servidor disponível"; feedback.textContent = "Nenhum servidor cadastrado para esta empresa."; return; }
      const salvo = localStorage.getItem(storageKey);
      machineSelect.value = maquinas.some(maquina => String(maquina.id) === salvo) ? salvo : String(maquinas[0].id);
      await carregarDados();
    } catch (erro) { feedback.textContent = erro.message; }
  }

  function agendarAtualizacaoDiaria() {
    const agora = new Date();
    const proximoDia = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1, 0, 0, 5);
    window.setTimeout(() => {
      carregarDados().finally(agendarAtualizacaoDiaria);
    }, proximoDia.getTime() - agora.getTime());
  }

  machineSelect.addEventListener("change", carregarDados);
  exportButton.addEventListener("click", abrirRelatorio);
  reportAction.addEventListener("click", exportarRelatorio);
  closeReportButtons.forEach(button => button.addEventListener("click", () => { if (!reportBusy) reportDialog.close(); }));
  reportDialog.addEventListener("cancel", evento => { if (reportBusy) evento.preventDefault(); });
  reportDestinations.forEach(input => input.addEventListener("change", sincronizarControlesRelatorio));
  iniciar();
  agendarAtualizacaoDiaria();
})();
