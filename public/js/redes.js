(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const empresaId = sessionStorage.EMPRESA_ID;
  const chave = `aeroguard:redes:${empresaId}:${sessionStorage.ID_USUARIO || "visitante"}`;
  const datas = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium" });
  const numero = (n, casas = 2) => n === null || n === undefined ? "—" : new Intl.NumberFormat("pt-BR", { maximumFractionDigits: casas }).format(n);
  const taxa = n => n === null || n === undefined ? "—" : `${new Intl.NumberFormat("pt-BR", n > 0 && n < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }).format(n)} Mbps`;
  const pacotes = n => n === null || n === undefined ? "—" : `${new Intl.NumberFormat("pt-BR", n > 0 && n < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 1 }).format(n)} pps`;
  const data = d => d ? datas.format(new Date(d)) : "Sem registro";
  const volume = n => {
    if (n === null || n === undefined) return "—";
    const i = n ? Math.min(3, Math.floor(Math.log10(n) / 3)) : 0;
    return `${numero(n / 1000 ** i)} ${["B", "kB", "MB", "GB"][i]}`;
  };
  const duracao = s => {
    if (s === null || s === undefined) return "Não registrado";
    const n = Math.max(0, Math.floor(s)), h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60);
    return n && n % 86400 === 0 ? `${n / 86400}d` : h ? `${h}h${m ? ` ${m}min` : ""}` : m ? `${m}min${n % 60 ? ` ${n % 60}s` : ""}` : `${n}s`;
  };
  const estado = e => ({ UP: "Ativa (UP)", DOWN: "Sem operação (DOWN)", UNKNOWN: "Não informado (UNKNOWN)",
    LOWER_LAYER_DOWN: "Dependência local sem operação", DORMANT: "Dormente", TESTING: "Em verificação", NOT_PRESENT: "Não presente" }[e] || "Não registrado");
  let preferencias = {};
  try { preferencias = JSON.parse(localStorage.getItem(chave)) || {}; } catch { preferencias = {}; }
  let periodo = ["1h", "6h", "24h", "7d"].includes(preferencias.periodo) ? preferencias.periodo : "1h";
  let medida = preferencias.medida === "pacotes" ? "pacotes" : "trafego";
  let maquinaId = preferencias.maquinaId || "", interfaceNome = preferencias.interface || "";
  let dados = null, pausado = false, requisicao = null, relatorioEmAndamento = false, reiniciouFiltros = false;
  let recebidoNoNavegador = 0;
  let grafico, trecho = null, selecaoRelatorio = null;
  const dialogoRelatorio = $("report-dialog");
  const destinosRelatorio = dialogoRelatorio.querySelectorAll('[name="report-destination"]');
  const fecharRelatorio = dialogoRelatorio.querySelectorAll("[data-close-report]");

  const menuCompacto = window.matchMedia('(max-width: 560px)');
  function manterDestinoVisivel() {
    const menu = document.querySelector('.dashboard-nav');
    const destino = menu?.querySelector('.is-active');
    if (!menuCompacto.matches || !destino) return;
    const area = menu.getBoundingClientRect(), item = destino.getBoundingClientRect();
    if (item.right > area.right || item.left < area.left) menu.scrollLeft += item.left - area.left;
  }
  document.fonts.ready.then(manterDestinoVisivel);
  window.addEventListener('resize', manterDestinoVisivel, { passive: true });

  function feedback(mensagem) {
    $("feedback").textContent = mensagem;
    $("feedback").hidden = !mensagem;
  }

  function opcoes(select, itens, selecionado) {
    select.replaceChildren();
    for (const [valor, rotulo] of itens) select.add(new Option(rotulo, valor));
    select.value = String(selecionado || "");
    select.disabled = !itens.length;
    if (!itens.length) select.add(new Option("Sem registros", ""));
  }

  function parametros(congelar = false) {
    const p = new URLSearchParams({ periodo: congelar && dados ? dados.periodo.id : periodo });
    const maquina = congelar && dados ? dados.selecao.maquinaId : maquinaId;
    const interfaceSelecionada = congelar && dados ? dados.selecao.interface : interfaceNome;
    if (maquina) p.set("maquinaId", maquina);
    if (interfaceSelecionada) p.set("interface", interfaceSelecionada);
    if (congelar && dados?.fonte === "BASICA") p.set("fonte", "basica");
    if (congelar && dados) {
      p.set("inicio", dados.periodo.inicio); p.set("fim", dados.periodo.fim);
    } else if (trecho) {
      p.set("inicio", trecho.inicio); p.set("fim", trecho.fim);
    }
    return p;
  }

  function atualizarIdade() {
    if (!dados) return;
    const k = dados.indicadores;
    const instante = medida === "pacotes" ? dados.pacotes.coletadoEm : k.ultimoRecebidoEm || k.ultimoColetadoEm;
    if (!instante) { $("freshness").textContent = "—"; return; }
    const agora = new Date(dados.geradoEm).getTime() + performance.now() - recebidoNoNavegador;
    const segundos = Math.floor((agora - new Date(instante).getTime()) / 1000);
    $("freshness").textContent = segundos < 0 ? "Relógio divergente" : segundos < 60 ? `${segundos} s` : segundos < 3600 ? `${Math.floor(segundos / 60)} min` : `${numero(segundos / 3600, 1)} h`;
  }

  function desenhar() {
    if (!window.Chart) return;
    const css = getComputedStyle(document.documentElement);
    const paleta = ["--signal", "--mem"].map(c => css.getPropertyValue(c).trim());
    const fg = css.getPropertyValue("--muted").trim();
    const datasets = [["rx", "Recebimento RX"], ["tx", "Envio TX"]].map(([campo, label], i) => ({
      label, data: (medida === "pacotes" ? dados.pacotes.serie : dados.serie).map(p => ({ x: p.instante, y: p[campo] })),
      borderColor: paleta[i], backgroundColor: paleta[i] + "15",
      borderDash: i ? [6, 4] : [],
      borderWidth: 2, pointRadius: contexto => {
        const pontos = contexto.dataset.data, i = contexto.dataIndex;
        return pontos[i] && pontos[i].y !== null && (!pontos[i - 1] || pontos[i - 1].y === null)
          && (!pontos[i + 1] || pontos[i + 1].y === null) ? 2 : 0;
      }, pointHitRadius: 8, spanGaps: false,
      tension: 0, fill: false
    }));
    if (grafico) {
      grafico.data.datasets = datasets;
      grafico.options.scales.x.min = new Date(dados.periodo.inicio).getTime();
      grafico.options.scales.x.max = new Date(dados.periodo.fim).getTime();
      grafico.options.scales.y.title.text = medida === "pacotes" ? "pps" : "Mbps";
      grafico.update("none");
      return;
    }
    grafico = new Chart($("traffic-chart"), {
      type: "line", data: { datasets }, options: {
        responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
        interaction: { mode: "nearest", intersect: false },
        scales: {
          x: { type: "linear", min: new Date(dados.periodo.inicio).getTime(), max: new Date(dados.periodo.fim).getTime(),
            grid: { color: css.getPropertyValue("--border").trim() }, ticks: { color: fg, maxTicksLimit: 6,
              callback: v => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", ...(["24h", "7d"].includes(periodo) ? { day: "2-digit", month: "2-digit" } : {}) }).format(new Date(v)) } },
          y: { beginAtZero: true, grid: { color: css.getPropertyValue("--border").trim() }, title: { display: true, text: medida === "pacotes" ? "pps" : "Mbps", color: fg }, ticks: { color: fg, callback: v => new Intl.NumberFormat("pt-BR", v > 0 && v < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }).format(v) } }
        },
        plugins: { legend: { labels: { color: fg, boxWidth: 28, boxHeight: 0, padding: 18, font: { size: 13 } } }, tooltip: { callbacks: {
          title: itens => itens.length ? data(itens[0].parsed.x) + " · Brasília" : "",
          label: item => `${item.dataset.label}: ${(medida === "pacotes" ? pacotes : taxa)(item.parsed.y)}`
        } } }
      }
    });
  }

  function renderizar() {
    const k = dados.indicadores;
    const principal = medida === "pacotes" ? dados.pacotes : k;
    const formatar = medida === "pacotes" ? pacotes : taxa;
    const temContadores = [k.errosRx, k.errosTx, k.descartesRx].some(v => v !== null);
    maquinaId = String(dados.selecao.maquinaId || ""); interfaceNome = dados.selecao.interface || "";
    opcoes($("machine-select"), dados.maquinas.map(m => [m.id, m.hostname]), maquinaId);
    opcoes($("interface-select"), dados.interfaces.filter(i => String(i.maquinaId) === maquinaId).map(i => [i.interface, i.interface]), interfaceNome);
    $("source").textContent = k.intervalosValidos ? "Detalhes da interface disponíveis" : "Histórico de tráfego neste período";
    $("interface-state").textContent = `Último estado: ${estado(k.estado)}${dados.selecao.ativa ? "" : " · coleta desabilitada"}`;
    $("interface-state").classList.toggle("redes-state-down", ["DOWN", "LOWER_LAYER_DOWN"].includes(k.estado));
    $("update-time").textContent = `Atualizado ${data(dados.geradoEm)} · Brasília`;
    $("rx-current").textContent = formatar(principal.rxAtual); $("tx-current").textContent = formatar(principal.txAtual);
    $("rx-peak").textContent = `Pico no período: ${formatar(principal.picoRx)}`;
    $("tx-peak").textContent = `Pico no período: ${formatar(principal.picoTx)}`;
    $("rx-secondary").textContent = medida === "pacotes" ? `Tráfego: ${taxa(k.rxAtual)}` : `Pacotes: ${pacotes(dados.pacotes.rxAtual)}`;
    $("tx-secondary").textContent = medida === "pacotes" ? `Tráfego: ${taxa(k.txAtual)}` : `Pacotes: ${pacotes(dados.pacotes.txAtual)}`;
    for (const [direcao, valor, instante, nome] of [["rx", principal.picoRx, principal.picoRxEm, "recebimento RX"], ["tx", principal.picoTx, principal.picoTxEm, "envio TX"]]) {
      const botao = $(`${direcao}-peak-time`);
      botao.disabled = !(valor > 0 && instante);
      botao.setAttribute("aria-label", instante ? `Ver trecho do pico de ${nome} em ${data(instante)}` : `Ver pico de ${nome}`);
    }
    $("rx-errors").textContent = numero(k.errosRx, 0); $("tx-errors").textContent = numero(k.errosTx, 0); $("rx-drops").textContent = numero(k.descartesRx, 0);
    $("counter-note").textContent = !temContadores ? "Sem dados de erros neste período" : k.contadoresParciais ? "Totais parciais: há registros indisponíveis" : "Totais nos trechos acompanhados";
    $("freshness-label").textContent = trecho ? "Última medição do trecho" : medida === "pacotes" ? "Última captura de pacotes" : k.ultimoRecebidoEm ? "Última medição recebida" : "Última captura registrada";
    $("capture-time").textContent = data(medida === "pacotes" ? dados.pacotes.coletadoEm : k.ultimoColetadoEm);
    $("mean-rx").textContent = taxa(k.mediaRx); $("mean-tx").textContent = taxa(k.mediaTx);
    $("volume-rx").textContent = volume(k.volumeRxBytes); $("volume-tx").textContent = volume(k.volumeTxBytes);
    $("summary-values").hidden = !k.intervalosValidos;
    $("observed-time").textContent = k.intervalosValidos
      ? `Tempo observado: ${duracao(k.duracaoObservadaSegundos)} no período de ${duracao((new Date(dados.periodo.fim) - new Date(dados.periodo.inicio)) / 1000)}. Médias e volumes consideram esse tempo.`
      : dados.serie.length ? "Há registros de tráfego. Médias e volumes não estão disponíveis neste período." : "Não há medições neste período.";
    $("coverage").textContent = k.coberturaPct === null ? "Indisponível" : `${numero(k.coberturaPct)}%`;
    $("valid-intervals").textContent = numero(k.intervalosValidos, 0);
    $("state-time").textContent = data(k.estadoEm);
    $("traffic-meta").textContent = `${dados.selecao.hostname || "Sem máquina"} · ${interfaceNome || "Sem interface"} · ${data(dados.periodo.inicio)} até ${data(dados.periodo.fim)} · Brasília`;
    $("traffic-observed").textContent = k.intervalosValidos
      ? `Tempo observado: ${duracao(k.duracaoObservadaSegundos)} de ${duracao((new Date(dados.periodo.fim) - new Date(dados.periodo.inicio)) / 1000)}. Escala vertical automática.`
      : dados.serie.length ? "Histórico de taxas sem duração registrada. Escala vertical automática." : "Sem medições neste período.";
    const serieAtiva = medida === "pacotes" ? dados.pacotes.serie : dados.serie;
    $("traffic-title").textContent = medida === "pacotes" ? "Pacotes ao longo do tempo" : "Tráfego ao longo do tempo";
    $("traffic-chart").setAttribute("aria-label", `Histórico de recepção e transmissão em ${medida === "pacotes" ? "pacotes por segundo" : "Mbps"}`);
    $("traffic-empty").hidden = serieAtiva.some(p => p.rx !== null || p.tx !== null);
    $("traffic-empty").textContent = medida === "pacotes" ? "Não há leituras de pacotes neste período." : "Não há taxas registradas neste período.";
    const tcp = dados.tcp;
    $("tcp-established").textContent = numero(tcp.estabelecidas, 0);
    $("tcp-syn").textContent = numero(tcp.synRecebidos, 0);
    $("tcp-syn-peak").textContent = `Pico no período: ${numero(tcp.picoSyn, 0)}`;
    $("tcp-syn-peak").title = data(tcp.picoSynEm);
    $("tcp-drops").textContent = numero(tcp.descartes, 0);
    $("tcp-overflows").textContent = numero(tcp.filaExcedida, 0);
    $("tcp-status").textContent = tcp.pressao === true ? "Pressão TCP registrada" : tcp.synCookies > 0 ? "Respostas com SYN cookies" : tcp.pressao === false ? "Sem descartes nas leituras TCP" : "Sem dados das filas TCP";
    $("tcp-status").classList.toggle("redes-tcp-pressure", tcp.pressao === true || tcp.synCookies > 0);
    $("tcp-scope").textContent = `Máquina inteira · ${tcp.coletadoEm ? `última leitura em ${data(tcp.coletadoEm)} · Brasília` : "Sem leituras TCP neste período"}`;
    $("tcp-focus").hidden = !tcp.pressaoEm;
    $("collection-notes").replaceChildren(...dados.observacoes.map(s => { const li = document.createElement("li"); li.textContent = s; return li; }));
    renderizarOcorrencias();
    $("interface-table").replaceChildren();
    const outras = dados.interfaces.filter(i => String(i.maquinaId) === maquinaId && i.interface !== interfaceNome);
    $("other-interfaces").hidden = !outras.length;
    for (const i of outras) {
      const tr = document.createElement("tr");
      for (const s of [i.interface, estado(i.estado), data(i.coletadoEm)]) {
        const td = document.createElement("td"); td.textContent = s; tr.append(td);
      }
      const td = document.createElement("td"), botao = document.createElement("button");
      botao.className = "btn btn--secondary"; botao.type = "button"; botao.textContent = "Ver tráfego";
      botao.setAttribute("aria-label", `Ver tráfego da interface ${i.interface}`);
      botao.addEventListener("click", () => { interfaceNome = i.interface; trecho = null; carregar(); window.scrollTo({ top: 0, behavior: "smooth" }); });
      td.append(botao); tr.append(td); $("interface-table").append(tr);
    }
    document.querySelectorAll("[data-period]").forEach(b => { const ativo = b.dataset.period === periodo; b.classList.toggle("is-active", ativo); b.setAttribute("aria-pressed", String(ativo)); });
    document.querySelectorAll("[data-measure]").forEach(b => { const ativo = b.dataset.measure === medida; b.classList.toggle("is-active", ativo); b.setAttribute("aria-pressed", String(ativo)); });
    $("export-report").disabled = !interfaceNome || relatorioEmAndamento;
    $("focus-info").hidden = !trecho;
    $("focus-label").textContent = trecho?.rotulo || "Trecho da ocorrência selecionada";
    $("pause").disabled = !!trecho;
    $("pause").setAttribute("aria-pressed", String(pausado || !!trecho));
    $("pause").textContent = trecho ? "Trecho histórico" : pausado ? "Retomar atualização" : "Pausar atualização";
    desenhar();
    atualizarIdade();
    try { localStorage.setItem(chave, JSON.stringify({ maquinaId, interface: interfaceNome, periodo: trecho?.anterior || periodo, medida })); } catch {}
  }

  function renderizarOcorrencias() {
    const ocorrencias = dados.ocorrencias || [];
    $("occurrences-wrap").hidden = !ocorrencias.length;
    $("occurrences-empty").hidden = !!ocorrencias.length;
    const k = dados.indicadores;
    $("occurrences-empty").textContent = [k.errosRx, k.errosTx, k.descartesRx].every(v => v === 0)
      ? "Nenhum erro ou descarte registrado nos trechos acompanhados." : "Não há ocorrências nos registros disponíveis.";
    $("occurrence-count").textContent = !ocorrencias.length ? "" : dados.totalOcorrencias > ocorrencias.length
      ? `${ocorrencias.length} de ${dados.totalOcorrencias} registros` : `${ocorrencias.length} registro${ocorrencias.length === 1 ? "" : "s"}`;
    $("occurrence-table").replaceChildren();
    for (const o of ocorrencias) {
      const tr = document.createElement("tr");
      for (const valor of [data(o.instante), o.origem || interfaceNome, o.descricao, numero(o.quantidade, 0)]) {
        const td = document.createElement("td"); td.textContent = valor; tr.append(td);
      }
      const td = document.createElement("td"), botao = document.createElement("button");
      botao.className = "btn btn--secondary"; botao.type = "button"; botao.textContent = "Ver horário";
      botao.setAttribute("aria-label", `Ver o trecho de ${data(o.instante)}`);
      botao.addEventListener("click", () => abrirTrecho(o.instante, "Trecho da ocorrência selecionada"));
      td.append(botao); tr.append(td); $("occurrence-table").append(tr);
    }
  }

  function abrirTrecho(instante, rotulo) {
    if (!dados || instante === null || instante === undefined) return;
    const t = new Date(instante).getTime();
    if (!Number.isFinite(t)) return;
    trecho = { inicio: new Date(Math.max(new Date(dados.periodo.inicio).getTime(), t - 1800000)).toISOString(),
      fim: new Date(Math.min(new Date(dados.periodo.fim).getTime(), t + 1800000)).toISOString(), anterior: trecho?.anterior || periodo, rotulo };
    periodo = "1h"; carregar(); $("traffic-meta").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function carregar() {
    $("export-report").disabled = true;
    requisicao?.abort();
    const controle = new AbortController(); requisicao = controle;
    const inicioConsulta = performance.now();
    $("refresh").disabled = true;
    try {
      const resposta = await fetch(`/monitoramento/redes/${empresaId}?${parametros()}`, { signal: controle.signal });
      const conteudo = await resposta.json();
      $("api-response").textContent = `API AeroGuard · HTTP ${resposta.status} · ${numero(performance.now() - inicioConsulta, 0)} ms`;
      if (!resposta.ok) {
        if (resposta.status === 404 && !reiniciouFiltros) { reiniciouFiltros = true; maquinaId = ""; interfaceNome = ""; return carregar(); }
        throw new Error(conteudo.mensagem || "Não foi possível consultar a análise.");
      }
      dados = conteudo; recebidoNoNavegador = performance.now(); renderizar();
      feedback(window.Chart ? "" : "Os gráficos não puderam ser carregados. Os indicadores e o relatório continuam disponíveis.");
    } catch (erro) {
      if (erro.name !== "AbortError") { feedback(erro.message || "Falha de conexão. Atualize a análise."); if (erro instanceof TypeError) $("api-response").textContent = "Falha na consulta HTTP à API AeroGuard"; }
    } finally {
      if (requisicao === controle) $("refresh").disabled = false;
    }
  }

  function controlesRelatorio() {
    const enviar = dialogoRelatorio.querySelector('[name="report-destination"]:checked').value === "slack";
    $("generate-report").textContent = enviar ? "Enviar pelo Slack" : "Baixar PDF";
    $("generate-report").disabled = relatorioEmAndamento;
    $("report-download").disabled = relatorioEmAndamento;
    fecharRelatorio.forEach(b => b.disabled = relatorioEmAndamento);
    destinosRelatorio.forEach(input => input.disabled = relatorioEmAndamento || (input.value === "slack" && !selecaoRelatorio?.slackAtivo));
  }

  function abrirRelatorio() {
    if (!dados?.selecao.interface || $("export-report").disabled) return;
    selecaoRelatorio = { parametros: parametros(true).toString(),
      hostname: dados.selecao.hostname, interface: dados.selecao.interface,
      inicio: dados.periodo.inicio, fim: dados.periodo.fim,
      slackAtivo: Boolean(dados.configuracaoSlack?.canal_relatorios), canal: dados.configuracaoSlack?.canal_relatorios };
    $("report-machine").textContent = selecaoRelatorio.hostname;
    $("report-interface").textContent = selecaoRelatorio.interface;
    $("report-period").textContent = data(selecaoRelatorio.inicio);
    $("report-reference").textContent = data(selecaoRelatorio.fim);
    $("slack-destination").textContent = selecaoRelatorio.slackAtivo
      ? `Canal configurado: ${selecaoRelatorio.canal}` : "O canal de relatórios do Slack ainda não está configurado para esta empresa.";
    dialogoRelatorio.querySelector('[value="download"]').checked = true;
    $("report-feedback").textContent = "";
    $("report-download").hidden = true;
    controlesRelatorio();
    dialogoRelatorio.showModal();
  }

  async function gerarRelatorio(enviarSlack = dialogoRelatorio.querySelector('[name="report-destination"]:checked').value === "slack") {
    if (!selecaoRelatorio || relatorioEmAndamento) return;
    const snapshot = selecaoRelatorio;
    relatorioEmAndamento = true;
    controlesRelatorio();
    dialogoRelatorio.setAttribute("aria-busy", "true");
    $("report-download").hidden = true;
    $("report-feedback").textContent = enviarSlack ? "Gerando e enviando PDF pelo Slack..." : "Gerando PDF...";
    try {
      const resposta = await fetch(`/monitoramento/redes/${empresaId}/relatorios${enviarSlack ? "/slack" : ""}?${snapshot.parametros}`, {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}"
      });
      if (!resposta.ok) {
        const erro = await resposta.json().catch(() => ({}));
        throw new Error(erro.mensagem || "Não foi possível gerar o relatório.");
      }
      if (enviarSlack) {
        const resultado = await resposta.json();
        $("report-feedback").textContent = resultado.mensagem;
        $("report-download").hidden = false;
      } else {
        if (!resposta.headers.get("content-type")?.includes("application/pdf")) throw new Error("O relatório não retornou um PDF válido.");
        const url = URL.createObjectURL(await resposta.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = "AeroGuard-Relatorio-Rede.pdf";
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        $("report-feedback").textContent = "PDF disponível para download.";
      }
    } catch (erro) {
      $("report-download").hidden = !enviarSlack;
      $("report-feedback").textContent = enviarSlack && erro instanceof TypeError
        ? "Falha de comunicação. Confira o canal Slack antes de tentar novamente." : erro.message || "Não foi possível gerar o relatório.";
    } finally {
      relatorioEmAndamento = false;
      controlesRelatorio();
      dialogoRelatorio.removeAttribute("aria-busy");
    }
  }

  $("machine-select").addEventListener("change", () => { maquinaId = $("machine-select").value; interfaceNome = ""; trecho = null; carregar(); });
  $("interface-select").addEventListener("change", () => { interfaceNome = $("interface-select").value; trecho = null; carregar(); });
  $("reset-window").addEventListener("click", () => { periodo = trecho?.anterior || periodo; trecho = null; carregar(); });
  $("rx-peak-time").addEventListener("click", () => abrirTrecho((medida === "pacotes" ? dados?.pacotes : dados?.indicadores)?.picoRxEm, "Trecho do pico de recebimento RX"));
  $("tx-peak-time").addEventListener("click", () => abrirTrecho((medida === "pacotes" ? dados?.pacotes : dados?.indicadores)?.picoTxEm, "Trecho do pico de envio TX"));
  $("tcp-focus").addEventListener("click", () => abrirTrecho(dados?.tcp.pressaoEm, "Trecho da pressão TCP registrada"));
  $("refresh").addEventListener("click", carregar);
  $("pause").addEventListener("click", () => { pausado = !pausado; $("pause").setAttribute("aria-pressed", String(pausado)); $("pause").textContent = pausado ? "Retomar atualização" : "Pausar atualização"; });
  $("export-report").addEventListener("click", abrirRelatorio);
  $("generate-report").addEventListener("click", () => gerarRelatorio());
  $("report-download").addEventListener("click", () => gerarRelatorio(false));
  fecharRelatorio.forEach(b => b.addEventListener("click", () => { if (!relatorioEmAndamento) dialogoRelatorio.close(); }));
  dialogoRelatorio.addEventListener("cancel", event => { if (relatorioEmAndamento) event.preventDefault(); });
  destinosRelatorio.forEach(input => input.addEventListener("change", controlesRelatorio));
  document.querySelectorAll("[data-period]").forEach(b => b.addEventListener("click", () => { periodo = b.dataset.period; trecho = null; carregar(); }));
  document.querySelectorAll("[data-measure]").forEach(b => b.addEventListener("click", () => { medida = b.dataset.measure; if (dados) renderizar(); }));
  if (!/^[1-9]\d*$/.test(empresaId || "")) { feedback("Entre na sua conta para selecionar a empresa."); return; }
  carregar();
  setInterval(() => { if (!trecho && !pausado && !document.hidden && !requisicao?.signal.aborted && !$("refresh").disabled) carregar(); }, 15000);
  setInterval(atualizarIdade, 1000);
})();
