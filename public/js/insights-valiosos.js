(() => {
  "use strict";

  const empresaId = sessionStorage.EMPRESA_ID;
  const rankingBody = document.querySelector("#ranking-body");
  const diagnosticoTexto = document.querySelector("#diagnostico-principal");
  const selectedHost = document.querySelector("[data-selected-host]");
  const selectedBadge = document.querySelector("#selected-badge");
  const btnSlack = document.querySelector("#btn-slack");
  const slackFeedback = document.querySelector("#slack-feedback");
  const chartFeedback = document.querySelector("#chart-feedback");
  const chartSubtitulo = document.querySelector("#chart-subtitulo");

  let maquinaSelecionadaId = null;
  let componenteAtivo = "Memória";
  let ultimoPayload = null;
  let chart = null;
  let carregando = false;

  const ROTULOS_ESTADO = {
    RISCO_ALTO: { texto: "Risco Alto", classe: "badge insights-badge--danger" },
    ATENCAO: { texto: "Atenção", classe: "badge insights-badge--warning" },
    CALIBRANDO: { texto: "Calibrando", classe: "badge insights-badge--neutral" },
    SEM_SINAL: { texto: "Sem Sinal", classe: "badge insights-badge--neutral" },
    SAUDAVEL: { texto: "Saudável", classe: "badge badge--success" }
  };

  const formatarHora = (iso) => {
    const data = new Date(String(iso).replace(" ", "T"));
    if (Number.isNaN(data.getTime())) return String(iso);
    return data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  };

  const formatarPrazo = (minutos, estado) => {
    if (estado === "CALIBRANDO") return "Calibrando";
    if (estado === "SEM_SINAL") return "Sem sinal";
    if (minutos === 0) return "Atingido";
    if (minutos === null || minutos === undefined) return "Sem risco";
    if (minutos < 60) return `~${minutos} min`;
    const horas = Math.floor(minutos / 60);
    const resto = minutos % 60;
    return resto ? `~${horas}h ${resto}m` : `~${horas}h`;
  };

  const formatarTaxa = (taxa) => {
    if (taxa === null || taxa === undefined) return "—";
    const sinal = taxa > 0 ? "+" : "";
    return `${sinal}${Number(taxa).toFixed(1)}%/h`;
  };

  function aplicarBadge(elemento, estado) {
    const info = ROTULOS_ESTADO[estado] || ROTULOS_ESTADO.CALIBRANDO;
    elemento.className = info.classe;
    elemento.textContent = info.texto;
  }

  function renderizarKpis(kpis) {
    document.querySelector('[data-kpi="monitorados"]').textContent = kpis.monitorados ?? 0;
    document.querySelector('[data-kpi="riscoAlto"]').textContent = kpis.riscoAlto ?? 0;
    document.querySelector('[data-kpi="atencao"]').textContent = kpis.atencao ?? 0;
    document.querySelector('[data-kpi="saudavel"]').textContent = kpis.saudavel ?? 0;
    document.querySelector('[data-kpi="semSinal"]').textContent = kpis.semSinal ?? 0;
  }

  function renderizarDiagnostico(selecionada) {
    if (!selecionada) {
      selectedHost.textContent = "Nenhum servidor";
      aplicarBadge(selectedBadge, "SEM_SINAL");
      diagnosticoTexto.textContent = "Nenhuma máquina cadastrada para esta empresa.";
      btnSlack.disabled = true;
      return;
    }

    selectedHost.textContent = selecionada.hostname;
    aplicarBadge(selectedBadge, selecionada.estado);
    diagnosticoTexto.textContent = selecionada.diagnostico_principal;
    const acionavel = selecionada.estado === "RISCO_ALTO" || selecionada.estado === "ATENCAO";
    btnSlack.disabled = !acionavel;
  }

  function renderizarRanking(ranking, selecionadaId) {
    rankingBody.replaceChildren();
    if (!ranking.length) {
      const tr = document.createElement("tr");
      tr.innerHTML = '<td colspan="5">Nenhuma máquina encontrada.</td>';
      rankingBody.append(tr);
      return;
    }

    ranking.forEach((item) => {
      const tr = document.createElement("tr");
      tr.tabIndex = 0;
      if (Number(item.id) === Number(selecionadaId)) {
        tr.classList.add("is-selected");
      }

      const tdHost = document.createElement("td");
      tdHost.textContent = item.hostname;

      const tdEstado = document.createElement("td");
      const badge = document.createElement("span");
      aplicarBadge(badge, item.estado);
      tdEstado.append(badge);

      const tdComp = document.createElement("td");
      tdComp.textContent = item.componente_principal || "—";

      const tdPrazo = document.createElement("td");
      tdPrazo.textContent = formatarPrazo(item.minutos_restantes, item.estado);

      const tdDiag = document.createElement("td");
      tdDiag.textContent = item.diagnostico_principal;

      tr.append(tdHost, tdEstado, tdComp, tdPrazo, tdDiag);

      const selecionar = () => {
        if (Number(maquinaSelecionadaId) === Number(item.id)) return;
        maquinaSelecionadaId = item.id;
        slackFeedback.textContent = "";
        carregar();
      };
      tr.addEventListener("click", selecionar);
      tr.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selecionar();
        }
      });

      rankingBody.append(tr);
    });
  }

  function renderizarCards(selecionada) {
    ["Memória", "CPU", "Disco"].forEach((nome) => {
      const recurso = selecionada && selecionada.recursos && selecionada.recursos[nome];
      const badge = document.querySelector(`[data-card-badge="${nome}"]`);
      const usoEl = document.querySelector(`[data-card-uso="${nome}"]`);
      const barEl = document.querySelector(`[data-card-bar="${nome}"]`);
      const limiteEl = document.querySelector(`[data-card-limite="${nome}"]`);
      const taxaEl = document.querySelector(`[data-card-taxa="${nome}"]`);
      const prazoEl = document.querySelector(`[data-card-prazo="${nome}"]`);
      const diagEl = document.querySelector(`[data-card-diag="${nome}"]`);

      if (!recurso) {
        aplicarBadge(badge, "CALIBRANDO");
        usoEl.textContent = "—";
        barEl.style.width = "0%";
        limiteEl.textContent = "80%";
        taxaEl.textContent = "—";
        prazoEl.textContent = "—";
        diagEl.textContent = "Aguardando cálculo.";
        return;
      }

      aplicarBadge(badge, recurso.estado);
      usoEl.textContent = recurso.uso_atual !== null ? `${recurso.uso_atual.toFixed(1)}%` : "—";
      const pct = recurso.uso_atual !== null ? Math.max(0, Math.min(100, recurso.uso_atual)) : 0;
      barEl.style.width = `${pct}%`;
      limiteEl.textContent = `${recurso.limite_alerta}%`;
      taxaEl.textContent = formatarTaxa(recurso.taxa_hora);
      prazoEl.textContent = formatarPrazo(recurso.minutos_restantes, recurso.estado);
      diagEl.textContent = recurso.diagnostico;
    });
  }

  function renderizarGrafico() {
    if (chart) chart.destroy();
    if (!ultimoPayload || !ultimoPayload.selecionada) {
      chartFeedback.textContent = "Selecione um servidor para visualizar o histórico e a projeção.";
      return;
    }

    const historico = (ultimoPayload.series && ultimoPayload.series[componenteAtivo]) || [];
    const projecao = (ultimoPayload.projecoes && ultimoPayload.projecoes[componenteAtivo]) || [];
    const recurso = ultimoPayload.selecionada.recursos && ultimoPayload.selecionada.recursos[componenteAtivo];
    const limite = recurso ? recurso.limite_alerta : 80;

    if (!historico.length) {
      chartFeedback.textContent = `Sem capturas recentes de ${componenteAtivo} nas últimas 3 horas.`;
      chartSubtitulo.textContent = `${ultimoPayload.selecionada.hostname} · ${componenteAtivo}`;
      return;
    }

    const labelsHistorico = historico.map((p) => formatarHora(p.minuto));
    const labelsProjecao = projecao.slice(1).map((p) => formatarHora(p.minuto));
    const labels = [...labelsHistorico, ...labelsProjecao];

    const dadosHistorico = [
      ...historico.map((p) => p.valor),
      ...new Array(labelsProjecao.length).fill(null)
    ];

    const dadosProjecao = new Array(Math.max(0, historico.length - 1)).fill(null);
    if (projecao.length) {
      dadosProjecao.push(historico[historico.length - 1].valor);
      projecao.slice(1).forEach((p) => dadosProjecao.push(p.valor));
    }

    const dadosLimite = new Array(labels.length).fill(limite);

    chart = new Chart(document.querySelector("#insights-chart"), {
      type: "line",
      data: {
        labels: labels,
        datasets: [
          {
            label: `${componenteAtivo} (Real 3h)`,
            data: dadosHistorico,
            borderColor: "#5B8DEF",
            backgroundColor: "rgba(91,141,239,0.14)",
            fill: true,
            tension: 0.2,
            borderWidth: 2,
            pointRadius: 0
          },
          {
            label: `${componenteAtivo} (Projeção 2h)`,
            data: dadosProjecao,
            borderColor: "#00AEEF",
            borderDash: [6, 6],
            fill: false,
            tension: 0.1,
            borderWidth: 2,
            pointRadius: 0
          },
          {
            label: `Limite (${limite}%)`,
            data: dadosLimite,
            borderColor: "#F2B84B",
            borderDash: [4, 4],
            fill: false,
            borderWidth: 1.5,
            pointRadius: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (context) => context.parsed.y !== null ? `${context.dataset.label}: ${context.parsed.y}%` : ""
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: "rgba(184,194,204,0.65)", maxTicksLimit: 8 }
          },
          y: {
            min: 0,
            max: 100,
            grid: { color: "rgba(184,194,204,0.07)" },
            ticks: { color: "rgba(184,194,204,0.65)", callback: (value) => `${value}%` }
          }
        }
      }
    });

    chartSubtitulo.textContent = `${ultimoPayload.selecionada.hostname} · ${componenteAtivo} (últimas 3h + próximas 2h)`;
    chartFeedback.textContent = recurso ? recurso.diagnostico : "Projeção calculada pelo worker preditivo.";
  }

  async function carregar() {
    if (!empresaId) {
      diagnosticoTexto.textContent = "Faça login para consultar os insights preditivos.";
      return;
    }
    if (carregando) return;
    carregando = true;
    try {
      const params = new URLSearchParams();
      if (maquinaSelecionadaId) params.set("maquinaId", maquinaSelecionadaId);
      const sufixo = params.toString() ? `?${params.toString()}` : "";
      const resposta = await fetch(`/monitoramento/preditiva/${encodeURIComponent(empresaId)}${sufixo}`);
      const dados = await resposta.json();
      if (!resposta.ok) throw new Error(dados.mensagem || "Não foi possível carregar os insights.");

      ultimoPayload = dados;
      if (dados.selecionada) {
        maquinaSelecionadaId = dados.selecionada.id;
      }

      renderizarKpis(dados.kpis);
      renderizarDiagnostico(dados.selecionada);
      renderizarRanking(dados.ranking, maquinaSelecionadaId);
      renderizarCards(dados.selecionada);
      renderizarGrafico();
    } catch (erro) {
      diagnosticoTexto.textContent = erro.message;
      chartFeedback.textContent = erro.message;
    } finally {
      carregando = false;
    }
  }

  document.querySelectorAll("[data-comp-tab]").forEach((botao) => {
    botao.addEventListener("click", () => {
      componenteAtivo = botao.dataset.compTab;
      document.querySelectorAll("[data-comp-tab]").forEach((outro) => {
        const ativo = outro === botao;
        outro.classList.toggle("is-active", ativo);
        outro.setAttribute("aria-pressed", String(ativo));
      });
      renderizarGrafico();
    });
  });

  btnSlack.addEventListener("click", async () => {
    if (!empresaId || !maquinaSelecionadaId) return;
    btnSlack.disabled = true;
    slackFeedback.textContent = "Enviando alerta para o Slack...";
    try {
      const resposta = await fetch("/monitoramento/preditiva/slack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ empresaId: Number(empresaId), maquinaId: Number(maquinaSelecionadaId) })
      });
      const dados = await resposta.json();
      if (!resposta.ok) throw new Error(dados.mensagem || "Não foi possível acionar o Slack.");
      slackFeedback.textContent = dados.mensagem;
    } catch (erro) {
      slackFeedback.textContent = erro.message;
    } finally {
      renderizarDiagnostico(ultimoPayload && ultimoPayload.selecionada);
    }
  });

  carregar();
  setInterval(carregar, 30000);
})();
