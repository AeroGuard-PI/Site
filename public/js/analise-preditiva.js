(function () {
  "use strict";

  const MINUTOS_MAX_ATE_80 = 2880;
  const MINUTOS_MAX_ATE_100 = 10080;
  const TAXA_MIN_ATE_80 = 0.2;
  const TAXA_MIN_ATE_100 = 0.1;

  function obterNumeroOuZero(valor) {
    if (valor !== null && valor !== undefined) {
      const numero = Number(valor);
      if (!Number.isNaN(numero)) {
        return numero;
      }
    }
    return 0;
  }

  function calcularEta80Min(recurso) {
    if (!recurso || recurso.uso_atual === null || recurso.uso_atual === undefined) {
      return null;
    }
    const uso = Number(recurso.uso_atual);
    if (Number.isNaN(uso) || uso >= 80) {
      return null;
    }
    if (recurso.minutos_restantes !== null && recurso.minutos_restantes !== undefined) {
      const minRest = Number(recurso.minutos_restantes);
      if (!Number.isNaN(minRest) && minRest >= 0) {
        return minRest;
      }
    }
    if (recurso.taxa_hora !== null && recurso.taxa_hora !== undefined) {
      const taxa = Number(recurso.taxa_hora);
      if (!Number.isNaN(taxa) && taxa >= TAXA_MIN_ATE_80) {
        return Math.round(((80 - uso) / taxa) * 60);
      }
    }
    return null;
  }

  function calcularEta100Min(recurso) {
    if (!recurso || recurso.uso_atual === null || recurso.uso_atual === undefined) {
      return null;
    }
    const uso = Number(recurso.uso_atual);
    if (Number.isNaN(uso) || uso < 80) {
      return null;
    }
    if (recurso.taxa_hora !== null && recurso.taxa_hora !== undefined) {
      const taxa = Number(recurso.taxa_hora);
      if (!Number.isNaN(taxa) && taxa >= TAXA_MIN_ATE_100) {
        return Math.round(((100 - uso) / taxa) * 60);
      }
    }
    return null;
  }

  function calcularDescontoRecurso(recurso, incluirItil) {
    if (!recurso || recurso.uso_atual === null || recurso.uso_atual === undefined || recurso.estado === "SEM_SINAL" || recurso.estado === "CALIBRANDO") {
      return {
        desconto: 0,
        motivos: [],
        severidade: "neutral",
        eta80Min: null,
        eta100Min: null
      };
    }

    const uso = Number(recurso.uso_atual);
    if (Number.isNaN(uso)) {
      return {
        desconto: 0,
        motivos: [],
        severidade: "neutral",
        eta80Min: null,
        eta100Min: null
      };
    }

    const eta80 = calcularEta80Min(recurso);
    const eta100 = calcularEta100Min(recurso);
    let desconto = 0;
    const motivos = [];

    if (uso >= 90) {
      desconto += 60;
      motivos.push("Uso extremo >= 90% (-60)");
    } else if (uso >= 80) {
      desconto += 50;
      motivos.push("Acima de 80% (-50)");
    } else if (uso >= 70) {
      desconto += 25;
      motivos.push("Margem curta >= 70% (-25)");
    }

    if (uso < 80 && eta80 !== null) {
      if (eta80 <= 120) {
        desconto += 25;
        motivos.push("Estouro em <= 2h (-25)");
      } else if (eta80 <= 480) {
        desconto += 10;
        motivos.push("Alta até 80% em 2h-8h (-10)");
      }
    } else if (uso >= 80 && eta100 !== null && eta100 <= 4320) {
      desconto += 10;
      motivos.push("Rumo a 100% em <= 72h (-10)");
    }

    if (incluirItil === true) {
      desconto += 10;
      motivos.push("Crônico ITIL 24h (-10)");
    }

    let severidade = "ok";
    if (uso >= 80 || desconto >= 25) {
      severidade = "danger";
    } else if (desconto > 0) {
      severidade = "warning";
    }

    return {
      desconto: desconto,
      motivos: motivos,
      severidade: severidade,
      eta80Min: eta80,
      eta100Min: eta100
    };
  }

  function calcularSaudeServidor(maquina) {
    if (!maquina) {
      return { nota: null, faixa: "neutral", rotulo: "Sem dados", descontos: {}, totalDesconto: 0 };
    }
    if (maquina.estado === "SEM_SINAL") {
      return { nota: null, faixa: "neutral", rotulo: "Sem sinal", descontos: {}, totalDesconto: 0 };
    }
    if (maquina.estado === "CALIBRANDO") {
      return { nota: null, faixa: "neutral", rotulo: "Calibrando", descontos: {}, totalDesconto: 0 };
    }

    const minRisco = Math.max(0, obterNumeroOuZero(maquina.exposicao_24h && maquina.exposicao_24h.minutos_em_risco));
    const ehCronico = minRisco >= 30;
    const compItil = maquina.componente_principal || "CPU";
    const recursos = maquina.recursos || {};

    const dCpu = calcularDescontoRecurso(recursos.CPU, ehCronico && compItil === "CPU");
    const dMem = calcularDescontoRecurso(recursos["Memória"], ehCronico && compItil === "Memória");
    const dDisco = calcularDescontoRecurso(recursos.Disco, ehCronico && compItil === "Disco");

    const totalDesconto = dCpu.desconto + dMem.desconto + dDisco.desconto;
    const nota = Math.max(0, 100 - totalDesconto);

    let faixa = "danger";
    let rotulo = "Crítico";
    if (nota >= 80) {
      faixa = "ok";
      rotulo = "Saudável";
    } else if (nota >= 51) {
      faixa = "warning";
      rotulo = "Atenção";
    }

    return {
      nota: nota,
      faixa: faixa,
      rotulo: rotulo,
      totalDesconto: totalDesconto,
      descontos: {
        CPU: dCpu,
        "Memória": dMem,
        Disco: dDisco
      }
    };
  }

  function simularCenariosMaquina(selecionada, componente, contexto) {
    if (!selecionada || !selecionada.recursos) {
      return [];
    }
    const recurso = selecionada.recursos[componente];
    if (!recurso || recurso.uso_atual === null || recurso.uso_atual === undefined) {
      return [];
    }
    const usoBase = Number(recurso.uso_atual);
    if (Number.isNaN(usoBase)) {
      return [];
    }

    let limite = 80;
    if (recurso.limite_alerta !== null && recurso.limite_alerta !== undefined && Number(recurso.limite_alerta) > 0) {
      limite = Number(recurso.limite_alerta);
    }

    let taxaBase = 0;
    if (recurso.taxa_hora !== null && recurso.taxa_hora !== undefined && !Number.isNaN(Number(recurso.taxa_hora))) {
      taxaBase = Number(recurso.taxa_hora);
    }

    let valorHoraBrl = null;
    if (contexto && contexto.risco_sla && Number.isFinite(Number(contexto.risco_sla.valor_hora_brl))) {
      valorHoraBrl = Number(contexto.risco_sla.valor_hora_brl);
    }

    const definicoes = [
      { id: "atual", nome: "Ritmo atual (1,0x)", detalhe: "Tendência observada nas últimas 3h", deltaUso: 0, fatorTaxa: 1, ehAtual: true },
      { id: "embarque", nome: "Pico de embarque (+25%)", detalhe: "+5 p.p. de carga e ritmo 1,25x", deltaUso: 5, fatorTaxa: 1.25, ehAtual: false },
      { id: "tempestade", nome: "Tempestade ou feriado (+50%)", detalhe: "+10 p.p. de carga e ritmo 1,50x", deltaUso: 10, fatorTaxa: 1.5, ehAtual: false },
      { id: "preventiva", nome: "Ação preventiva (-20%)", detalhe: "Alívio imediato de 20% na carga", deltaUso: -Math.round(usoBase * 0.2 * 10) / 10, fatorTaxa: 0.5, ehAtual: false }
    ];

    const resultados = [];
    for (let i = 0; i < definicoes.length; i++) {
      const def = definicoes[i];
      let usoSimulado = usoBase + def.deltaUso;
      if (usoSimulado < 0) {
        usoSimulado = 0;
      }
      if (usoSimulado > 100) {
        usoSimulado = 100;
      }
      usoSimulado = Math.round(usoSimulado * 10) / 10;

      let taxaSimulada = taxaBase * def.fatorTaxa;
      if (def.id === "embarque" && taxaSimulada < 2) {
        taxaSimulada = 2;
      }
      if (def.id === "tempestade" && taxaSimulada < 4) {
        taxaSimulada = 4;
      }
      if (def.id === "preventiva" && taxaSimulada > 0) {
        taxaSimulada = taxaBase * 0.5;
      }

      let minutosRestantes = null;
      if (usoSimulado >= limite) {
        minutosRestantes = 0;
      } else if (taxaSimulada >= TAXA_MIN_ATE_80) {
        minutosRestantes = Math.round(((limite - usoSimulado) / taxaSimulada) * 60);
      }

      let estadoSimulado = "SAUDAVEL";
      if (usoSimulado >= limite || (minutosRestantes !== null && minutosRestantes <= 60)) {
        estadoSimulado = "RISCO_ALTO";
      } else if (minutosRestantes !== null && minutosRestantes <= 180) {
        estadoSimulado = "ATENCAO";
      }

      let riscoFinanceiroHora = 0;
      if (valorHoraBrl !== null) {
        if (estadoSimulado === "RISCO_ALTO") {
          riscoFinanceiroHora = valorHoraBrl;
        } else if (estadoSimulado === "ATENCAO") {
          riscoFinanceiroHora = Math.round(valorHoraBrl * 0.5 * 100) / 100;
        }
      }

      resultados.push({
        id: def.id,
        nome: def.nome,
        detalhe: def.detalhe,
        ehAtual: def.ehAtual,
        uso_projetado: usoSimulado,
        limite_alerta: limite,
        minutos_restantes: minutosRestantes,
        estado: estadoSimulado,
        risco_sla_hora_brl: riscoFinanceiroHora
      });
    }

    return resultados;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      calcularEta80Min: calcularEta80Min,
      calcularEta100Min: calcularEta100Min,
      calcularDescontoRecurso: calcularDescontoRecurso,
      calcularSaudeServidor: calcularSaudeServidor,
      simularCenariosMaquina: simularCenariosMaquina
    };
    return;
  }

  const empresaId = sessionStorage.EMPRESA_ID;
  const storageKey = `aeroguard.dashboard.maquina.${empresaId}`;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const ITENS_POR_PAGINA = 6;
  const GAUGE_ARC_LENGTH = 263.89;

  const select = document.querySelector("#machine-select");
  const fleetList = document.querySelector("#fleet-list");
  const rankingMeta = document.querySelector("#ranking-meta");
  const fleetPagination = document.querySelector("#fleet-pagination");
  const fleetPageInfo = document.querySelector("#fleet-page-info");
  const btnFleetPrev = document.querySelector("#btn-fleet-prev");
  const btnFleetNext = document.querySelector("#btn-fleet-next");
  const gaugeArc = document.querySelector("#gauge-arc");
  const gaugeScore = document.querySelector("#gauge-score");
  const gaugeBadge = document.querySelector("#gauge-badge");
  const saudeCardMeta = document.querySelector("#saude-card-meta");
  const saudeCardSub = document.querySelector("#saude-card-sub");
  const saudeBreakdown = document.querySelector("#saude-breakdown");
  const btnLegenda = document.querySelector("#btn-legenda");
  const modalLegenda = document.querySelector("#modal-legenda");
  const btnFecharLegenda = document.querySelector("#btn-fechar-legenda");
  const diagnosticoLista = document.querySelector("#diagnostico-lista");
  const selectedHost = document.querySelector("[data-selected-host]");
  const selectedStatus = document.querySelector("#selected-status");
  const btnSlack = document.querySelector("#btn-slack");
  const slackFeedback = document.querySelector("#slack-feedback");
  const chartFeedback = document.querySelector("#chart-feedback");
  const chartSubtitulo = document.querySelector("#chart-subtitulo");
  const legendLimite = document.querySelector("#legend-limite");
  const openScenarioBtn = document.querySelector("#open-scenario-simulator");
  const scenarioDialog = document.querySelector("#scenario-dialog");
  const btnFecharCenarios = document.querySelector("#btn-fechar-cenarios");
  const scenarioMeta = document.querySelector("#scenario-meta");
  const scenarioTableBody = document.querySelector("#scenario-table-body");
  const scenarioFleetSummary = document.querySelector("#scenario-fleet-summary");
  const kpiPrazoValor = document.querySelector("#kpi-prazo-valor");
  const kpiPrazoDetalhe = document.querySelector("#kpi-prazo-detalhe");
  const kpiProjecaoValor = document.querySelector("#kpi-projecao-valor");
  const kpiProjecaoDetalhe = document.querySelector("#kpi-projecao-detalhe");
  const kpiMargemValor = document.querySelector("#kpi-margem-valor");
  const kpiMargemDetalhe = document.querySelector("#kpi-margem-detalhe");
  const scenarioContext = document.querySelector("#scenario-context");

  let maquinaSelecionadaId = null;
  try {
    const idSalvo = localStorage.getItem(storageKey);
    if (idSalvo) {
      maquinaSelecionadaId = idSalvo;
    }
  } catch (erroStorage) {
    maquinaSelecionadaId = null;
  }
  let componenteAtivo = "Memória";
  let focarComponentePrincipal = true;
  let paginaFrota = 1;
  let ultimoPayload = null;
  let contextoOperacional = null;
  let chart = null;
  let indiceTransicaoAtual = -1;
  let carregando = false;
  let recarregarPendente = false;
  let enviandoSlack = false;

  const ROTULOS_ESTADO = {
    RISCO_ALTO: { texto: "Risco Alto", dot: "dot--sm insights-dot--danger" },
    ATENCAO: { texto: "Atenção", dot: "dot--sm dot--warning" },
    CALIBRANDO: { texto: "Calibrando", dot: "dot--sm insights-dot--neutral" },
    SEM_SINAL: { texto: "Sem Sinal", dot: "dot--sm insights-dot--neutral" },
    SAUDAVEL: { texto: "Saudável", dot: "dot--sm dot--success" }
  };

  function lerLimiteAlerta(recurso) {
    if (recurso && recurso.limite_alerta !== null && recurso.limite_alerta !== undefined) {
      const limite = Number(recurso.limite_alerta);
      if (!Number.isNaN(limite) && limite > 0) {
        return limite;
      }
    }
    return 80;
  }

  function formatarHora(dataTexto) {
    const data = new Date(String(dataTexto).replace(" ", "T"));
    if (Number.isNaN(data.getTime())) {
      return String(dataTexto);
    }
    return data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }

  function calcularHorarioRuptura(ultimoMinuto, minutosRestantes) {
    if (minutosRestantes === null || minutosRestantes === undefined || Number(minutosRestantes) <= 0) {
      return "";
    }
    let base;
    if (ultimoMinuto) {
      base = new Date(String(ultimoMinuto).replace(" ", "T"));
    } else {
      base = new Date();
    }
    if (Number.isNaN(base.getTime())) {
      base = new Date();
    }
    const horarioPrevisto = new Date(base.getTime() + Number(minutosRestantes) * 60000);
    return horarioPrevisto.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }

  function formatarPrazo(minutos, estado, curto) {
    if (estado === "CALIBRANDO") return "Calibrando";
    if (estado === "SEM_SINAL") return "Sem sinal";
    if (estado === "SAUDAVEL") return "Sem risco";
    if (minutos === null || minutos === undefined) {
      if (estado === "RISCO_ALTO" || estado === "ATENCAO") return "sem prazo";
      return "Sem risco";
    }
    const totalMin = Math.max(0, Math.round(Number(minutos)));
    if (totalMin === 0) {
      if (curto) return "0m";
      return "Atingido";
    }
    if (curto) {
      if (totalMin < 60) return `~${totalMin}m`;
      if (totalMin < 1440) {
        const horas = Math.floor(totalMin / 60);
        const resto = totalMin % 60;
        if (horas < 3 && resto > 0) return `~${horas}h${resto}m`;
        return `~${horas}h`;
      }
      const totalHoras = Math.round(totalMin / 60);
      const dias = Math.floor(totalHoras / 24);
      const restoHoras = totalHoras % 24;
      if (restoHoras > 0) return `~${dias}d ${restoHoras}h`;
      return `~${dias}d`;
    }
    if (totalMin < 60) return `~${totalMin} min`;
    if (totalMin >= 1440) {
      const dias = Math.ceil(totalMin / 1440);
      if (dias === 1) {
        return "~1 dia";
      }
      return `~${dias} dias`;
    }
    const horas = Math.floor(totalMin / 60);
    const minutosRestantes = totalMin % 60;
    if (minutosRestantes) {
      return `~${horas}h ${minutosRestantes}m`;
    }
    return `~${horas}h`;
  }

  function formatarTaxa(taxa) {
    if (taxa === null || taxa === undefined) return "-";
    const valor = Number(taxa);
    if (Math.abs(valor) < 0.05) return "0.0%/h";
    let sinal = "";
    if (valor > 0) {
      sinal = "+";
    }
    return `${sinal}${valor.toFixed(1)}%/h`;
  }

  function limitarPercentual(valor) {
    return Math.max(0, Math.min(100, Number(valor) || 0));
  }

  function formatarHorasMinutos(minutos) {
    const total = Math.max(0, Math.round(Number(minutos) || 0));
    if (total < 60) {
      return `${total} min`;
    }
    const horas = Math.floor(total / 60);
    const resto = total % 60;
    let restoTexto = String(resto);
    if (resto < 10) {
      restoTexto = `0${resto}`;
    }
    return `${horas}h ${restoTexto}m`;
  }

  function extrairDuracaoSemSinal(diagnostico) {
    const match = String(diagnostico || "").match(/Sem sinal há (\d+\s*(?:dias?|d|horas?|h|minutos?|min|m|segundos?|s))/i);
    if (match && match[1]) {
      return match[1]
        .replace(/\s*minutos?/i, " min")
        .replace(/\s*horas?/i, "h")
        .replace(/\s*dias?/i, "d")
        .replace(/\s*segundos?/i, "s");
    }
    return "";
  }

  function obterMenorMargemMaquina(maquina) {
    if (!maquina || !maquina.recursos) {
      return null;
    }
    const componentes = ["CPU", "Memória", "Disco"];
    let melhor = null;
    for (let i = 0; i < componentes.length; i++) {
      const nome = componentes[i];
      const rec = maquina.recursos[nome];
      if (!rec || rec.margem_limite === null || rec.margem_limite === undefined) {
        continue;
      }
      const margem = Number(rec.margem_limite);
      if (Number.isNaN(margem)) {
        continue;
      }
      if (melhor === null || margem < melhor.margem) {
        melhor = {
          componente: nome,
          margem: margem,
          uso_atual: rec.uso_atual,
          limite_alerta: rec.limite_alerta
        };
      }
    }
    return melhor;
  }

  function classeBadgeSaude(faixa) {
    if (faixa === "danger") return "badge badge--problem";
    if (faixa === "warning") return "badge badge--warning";
    if (faixa === "ok") return "badge badge--success";
    return "badge badge--neutral";
  }

  function infoEstado(estado) {
    return ROTULOS_ESTADO[estado] || ROTULOS_ESTADO.CALIBRANDO;
  }

  function componenteValido(nome) {
    return nome === "Memória" || nome === "CPU" || nome === "Disco";
  }

  function definirFeedbackSlack(texto, tipo) {
    slackFeedback.textContent = texto;
    let classe = "panel__meta insights-slack-feedback";
    if (tipo === "ok") {
      classe = "panel__meta insights-slack-feedback insights-slack-feedback--ok";
    } else if (tipo === "erro") {
      classe = "panel__meta insights-slack-feedback insights-slack-feedback--erro";
    }
    slackFeedback.className = classe;
  }

  function preencherSelect(ranking, selecionadaId) {
    select.replaceChildren();
    if (!ranking.length) {
      select.add(new Option("Nenhum servidor disponível", ""));
      return;
    }
    for (let i = 0; i < ranking.length; i++) {
      const item = ranking[i];
      select.add(new Option(item.hostname, String(item.id)));
    }
    if (selecionadaId) {
      select.value = String(selecionadaId);
    }
  }

  function adicionarAlerta(lista, titulo, texto, variante) {
    let tipoAlerta = "info";
    if (variante) {
      tipoAlerta = variante;
    }
    let simbolo = "i";
    if (tipoAlerta === "problem" || tipoAlerta === "warning") {
      simbolo = "!";
    } else if (tipoAlerta === "success") {
      simbolo = "✓";
    }
    const itemLista = document.createElement("li");
    itemLista.className = "alert";
    itemLista.innerHTML = `<span class="alert__icon alert__icon--${tipoAlerta}" aria-hidden="true">${simbolo}</span><div class="alert__text"><strong></strong><p></p></div>`;
    itemLista.querySelector("strong").textContent = titulo;
    itemLista.querySelector("p").textContent = texto;
    lista.append(itemLista);
  }

  function recomendacaoParaEstado(selecionada) {
    if (selecionada.estado === "SEM_SINAL") {
      return "Verifique se o agente coletor está ativo neste servidor.";
    }
    if (selecionada.estado === "CALIBRANDO") {
      return "Coletando amostra inicial de 10 minutos para projetar a tendência.";
    }
    if (selecionada.estado !== "RISCO_ALTO" && selecionada.estado !== "ATENCAO") {
      return "Operação estável, sem tendência de atingir o limite nas próximas horas.";
    }

    const prazo = formatarPrazo(selecionada.minutos_restantes, selecionada.estado);
    const componente = selecionada.componente_principal || "sistema";
    const diagnostico = (selecionada.diagnostico_principal || "").toLowerCase();
    const urgente = selecionada.estado === "RISCO_ALTO";

    if (componente === "Disco") {
      if (urgente) {
        return `Ação imediata em Disco (${prazo}). Revise crescimento de logs, arquivos temporários e retenção antes de acionar a equipe no Slack.`;
      }
      return `Disco em atenção (${prazo}). Revise crescimento de logs, arquivos temporários e retenção antes de acionar a equipe.`;
    }

    if (componente === "Memória") {
      if (urgente) {
        return `Ação imediata em Memória (${prazo}). Investigue processos com consumo crescente ou possível vazamento de memória (memory leak) e acione a equipe no Slack.`;
      }
      return `Monitore Memória de perto (${prazo}). Investigue processos com consumo crescente ou possível vazamento de memória (memory leak).`;
    }

    if (componente === "CPU") {
      if (diagnostico.indexOf("carga instável") !== -1 || diagnostico.indexOf("oscilação") !== -1) {
        return "CPU com carga instável. Investigue gargalo de aplicação, queries no banco ou garbage collection antes de escalar hardware.";
      }
      if (urgente) {
        return `Ação imediata em CPU (${prazo}). Verifique os processos ativos, redistribua a carga e acione a equipe no Slack.`;
      }
      return `Monitore CPU de perto (${prazo}). Verifique os processos ativos e avalie redistribuir a carga antes de atingir o limite.`;
    }

    if (urgente) {
      return `Ação imediata em ${componente} (${prazo}). Verifique os processos ativos e acione a equipe no Slack.`;
    }
    return `Monitore ${componente} de perto (${prazo}). Avalie redistribuir a carga antes de atingir o limite.`;
  }

  function montarTextoSituacaoAtual(selecionada) {
    let texto = "Sem dados preditivos disponíveis";
    if (selecionada.diagnostico_principal) {
      texto = selecionada.diagnostico_principal;
    }
    const componente = selecionada.componente_principal;
    if (componente && texto.indexOf(`${componente}:`) !== 0) {
      return `${componente}: ${texto}`;
    }
    return texto;
  }

  function listarOutrosAlertas(selecionada) {
    const componentes = ["Memória", "CPU", "Disco"];
    const textos = [];
    let temRiscoAlto = false;

    for (let i = 0; i < componentes.length; i++) {
      const nome = componentes[i];
      if (nome === selecionada.componente_principal) {
        continue;
      }
      const recurso = selecionada.recursos && selecionada.recursos[nome];
      if (!recurso) {
        continue;
      }
      const emAlerta = recurso.estado === "RISCO_ALTO" || recurso.estado === "ATENCAO";
      const perdeuSinal = recurso.estado === "SEM_SINAL" && selecionada.estado !== "SEM_SINAL";
      if (!emAlerta && !perdeuSinal) {
        continue;
      }
      if (recurso.estado === "RISCO_ALTO") {
        temRiscoAlto = true;
      }
      const rotuloEstado = infoEstado(recurso.estado).texto;
      const prazo = formatarPrazo(recurso.minutos_restantes, recurso.estado);
      textos.push(`${nome} (${rotuloEstado}, ${prazo})`);
    }

    return { textos: textos, temRiscoAlto: temRiscoAlto };
  }

  function renderizarDiagnostico(selecionada) {
    diagnosticoLista.replaceChildren();
    if (!selecionada) {
      selectedHost.textContent = "Nenhum servidor";
      selectedStatus.className = "badge badge--neutral";
      selectedStatus.textContent = "Sem sinal";
      adicionarAlerta(diagnosticoLista, "Sem servidores", "Nenhuma máquina cadastrada para esta empresa.", "info");
      btnSlack.disabled = true;
      if (!enviandoSlack) {
        definirFeedbackSlack("Selecione um servidor para acionar a equipe no Slack.", "");
      }
      return;
    }

    selectedHost.textContent = selecionada.hostname;
    selectedStatus.textContent = infoEstado(selecionada.estado).texto;

    let classeBadge = "badge badge--neutral";
    let variante = "info";
    if (selecionada.estado === "RISCO_ALTO") {
      classeBadge = "badge badge--problem";
      variante = "problem";
    } else if (selecionada.estado === "ATENCAO") {
      classeBadge = "badge badge--warning";
      variante = "warning";
    } else if (selecionada.estado === "SAUDAVEL") {
      classeBadge = "badge badge--success";
      variante = "success";
    }
    selectedStatus.className = classeBadge;

    adicionarAlerta(diagnosticoLista, "Situação atual", montarTextoSituacaoAtual(selecionada), variante);

    const outrosAlertas = listarOutrosAlertas(selecionada);
    if (outrosAlertas.textos.length > 0) {
      let varianteOutros = "warning";
      if (outrosAlertas.temRiscoAlto) {
        varianteOutros = "problem";
      }
      adicionarAlerta(diagnosticoLista, "Outros recursos em alerta", outrosAlertas.textos.join(" · "), varianteOutros);
    }

    const recursoCpu = selecionada.recursos && selecionada.recursos.CPU;
    const recursoMemoria = selecionada.recursos && selecionada.recursos["Memória"];
    if (
      recursoCpu &&
      recursoMemoria &&
      recursoCpu.uso_atual !== null &&
      recursoCpu.uso_atual !== undefined &&
      recursoMemoria.uso_atual !== null &&
      recursoMemoria.uso_atual !== undefined &&
      Number(recursoCpu.uso_atual) >= 65 &&
      Number(recursoMemoria.uso_atual) >= 65
    ) {
      const cpuSubindo = recursoCpu.taxa_hora !== null && Number(recursoCpu.taxa_hora) > 0.5;
      const memoriaSubindo = recursoMemoria.taxa_hora !== null && Number(recursoMemoria.taxa_hora) > 0.5;
      const cpuInstavel = String(recursoCpu.diagnostico || "").toLowerCase().indexOf("carga instável") >= 0;
      if (cpuSubindo || memoriaSubindo || cpuInstavel) {
        adicionarAlerta(
          diagnosticoLista,
          "Pressão combinada (CPU + Memória)",
          `CPU (${Number(recursoCpu.uso_atual).toFixed(1)}%) e Memória (${Number(recursoMemoria.uso_atual).toFixed(1)}%) estão altas ao mesmo tempo. Risco de contenção no servidor.`,
          "warning"
        );
      }
    }

    let textoRecomendacao = recomendacaoParaEstado(selecionada);
    if (contextoOperacional) {
      const clima = contextoOperacional.clima;
      if (clima && clima.disponivel && clima.nivel_impacto === "ALTO") {
        if (clima.condicao_humana && clima.efeito_operacional) {
          textoRecomendacao += " Clima adverso (" + clima.condicao_humana + "): " + clima.efeito_operacional + ".";
        } else if (clima.condicao_humana) {
          textoRecomendacao += " Clima adverso (" + clima.condicao_humana + "): pode elevar demanda de check-in.";
        } else if (clima.efeito_operacional) {
          textoRecomendacao += " Clima adverso: " + clima.efeito_operacional + ".";
        } else {
          textoRecomendacao += " Clima adverso no aeroporto pode elevar demanda de check-in.";
        }
      }
      const feriado = contextoOperacional.feriado;
      if (feriado && feriado.disponivel && feriado.janela_pico === true) {
        textoRecomendacao += " Janela de pico do feriado (" + feriado.nome + "): antecipe ação preventiva.";
      }
    }
    adicionarAlerta(diagnosticoLista, "Recomendação", textoRecomendacao, variante);

    const exposicao = selecionada.exposicao_24h || {};
    const minutosEmRisco = obterNumeroOuZero(exposicao.minutos_em_risco);
    const alertas24h = obterNumeroOuZero(exposicao.alertas_24h);
    let textoExposicao = `${minutosEmRisco} min acima do limite · ${alertas24h} alertas nas últimas 24h`;
    if (exposicao.pico_24h !== null && exposicao.pico_24h !== undefined && !Number.isNaN(Number(exposicao.pico_24h))) {
      textoExposicao += ` · Pico ${Number(exposicao.pico_24h).toFixed(1)}%`;
    }
    if (alertas24h >= 3 || (minutosEmRisco >= 15 && alertas24h >= 2)) {
      textoExposicao += " · Reincidente (Problema ITIL)";
    }
    let varianteExposicao = "info";
    if (minutosEmRisco > 0 || alertas24h > 0) {
      varianteExposicao = "warning";
    }
    adicionarAlerta(
      diagnosticoLista,
      "Exposição ao risco (24h)",
      textoExposicao,
      varianteExposicao
    );

    btnSlack.disabled = enviandoSlack;
    if (!enviandoSlack && slackFeedback.textContent === "Selecione um servidor para acionar a equipe no Slack.") {
      definirFeedbackSlack("", "");
    }
  }

  function selecionarMaquina(id) {
    if (!id || Number(maquinaSelecionadaId) === Number(id)) return;
    maquinaSelecionadaId = id;
    focarComponentePrincipal = true;
    try {
      localStorage.setItem(storageKey, String(id));
    } catch (erroStorage) {
      // Navegador pode bloquear localStorage em aba privada.
    }
    definirFeedbackSlack("", "");
    carregar();
  }

  function subtituloFrota(item) {
    const minRisco = Math.max(0, obterNumeroOuZero(item && item.exposicao_24h && item.exposicao_24h.minutos_em_risco));
    if (minRisco >= 15) {
      return "Exposição 24h: " + formatarHorasMinutos(minRisco);
    }
    if (item && item.so) {
      return item.so;
    }
    return "Monitoramento ativo";
  }

  function montarMetaItemFrota(item, menorMargem) {
    if (item.estado === "SEM_SINAL") {
      const dur = extrairDuracaoSemSinal(item.diagnostico_principal);
      if (dur) {
        return { texto: "Sem sinal " + dur, classe: "" };
      }
      return { texto: "Sem sinal", classe: "" };
    }
    if (item.estado === "CALIBRANDO") {
      return { texto: "Calibrando", classe: "" };
    }

    const comp = item.componente_principal || "Sistema";
    const rec = item.recursos && item.recursos[comp];
    let nomeCurto = comp;
    if (nomeCurto === "Memória") {
      nomeCurto = "RAM";
    }

    if (rec && rec.uso_atual !== null && rec.uso_atual !== undefined && !Number.isNaN(Number(rec.uso_atual))) {
      const uso = Number(rec.uso_atual);
      const limite = lerLimiteAlerta(rec);

      if (uso >= limite) {
        const min100 = calcularEta100Min(rec);
        if (min100 !== null && min100 <= MINUTOS_MAX_ATE_100) {
          return {
            texto: nomeCurto + " " + formatarPrazo(Math.max(1, min100), "RISCO_ALTO", true) + " p/ 100%",
            classe: "insights-server-meta--danger"
          };
        }
        return {
          texto: nomeCurto + " >" + Math.round(limite) + "% sem alívio",
          classe: "insights-server-meta--danger"
        };
      }

      const min80 = calcularEta80Min(rec);
      if (min80 !== null && min80 <= MINUTOS_MAX_ATE_80) {
        const prazoRampa = formatarPrazo(Math.max(1, min80), rec.estado, true);
        if (prazoRampa !== "Sem risco" && prazoRampa !== "Atingido") {
          let classeRampa = "insights-server-meta--tight";
          if (min80 <= 60) {
            classeRampa = "insights-server-meta--danger";
          }
          return {
            texto: nomeCurto + " " + prazoRampa + " p/ " + Math.round(limite) + "%",
            classe: classeRampa
          };
        }
      }

      const diagLower = String(rec.diagnostico || "").toLowerCase();
      if (rec.estado === "ATENCAO" && (diagLower.indexOf("carga instável") !== -1 || diagLower.indexOf("oscilação") !== -1)) {
        return {
          texto: nomeCurto + " oscilante",
          classe: "insights-server-meta--tight"
        };
      }

      if (rec.margem_limite !== null && rec.margem_limite !== undefined && !Number.isNaN(Number(rec.margem_limite)) && Number(rec.margem_limite) <= 10) {
        return {
          texto: nomeCurto + " · margem curta",
          classe: "insights-server-meta--tight"
        };
      }
    }

    if (menorMargem && menorMargem.margem <= 10) {
      let compMargem = menorMargem.componente;
      if (compMargem === "Memória") {
        compMargem = "RAM";
      }
      return {
        texto: compMargem + " · margem curta",
        classe: "insights-server-meta--tight"
      };
    }
    return { texto: "Estável (+2h)", classe: "" };
  }

  function criarIconeChevron() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "icon icon--16 insights-server-chevron");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", "#i-chevron-right");
    svg.append(use);
    return svg;
  }

  function criarItemFrota(item, selecionadaId) {
    const li = document.createElement("li");
    const botao = document.createElement("button");
    botao.type = "button";
    botao.className = "insights-server-item";
    botao.dataset.machineId = String(item.id);

    const selecionado = Number(item.id) === Number(selecionadaId);
    if (selecionado) {
      botao.classList.add("is-selected");
      botao.setAttribute("aria-current", "true");
    }

    const menorMargem = obterMenorMargemMaquina(item);
    let classeDot = infoEstado(item.estado).dot;
    if (item.estado === "SAUDAVEL" && menorMargem && menorMargem.margem <= 10) {
      classeDot = "dot--sm dot--warning";
    }

    const dot = document.createElement("span");
    dot.className = "dot " + classeDot;
    dot.setAttribute("aria-hidden", "true");

    const info = document.createElement("div");
    info.className = "insights-server-info";

    const host = document.createElement("span");
    host.className = "insights-server-host";
    host.textContent = item.hostname;

    const papel = document.createElement("span");
    papel.className = "insights-server-role";
    papel.textContent = subtituloFrota(item);
    info.append(host, papel);

    const metaDados = montarMetaItemFrota(item, menorMargem);
    const meta = document.createElement("span");
    meta.className = "insights-server-meta";
    if (metaDados.classe) {
      meta.classList.add(metaDados.classe);
    }
    meta.textContent = metaDados.texto;

    const chevron = criarIconeChevron();
    botao.append(dot, info, meta, chevron);

    botao.addEventListener("click", function () {
      const componentePrincipal = item.componente_principal || "";
      if (Number(maquinaSelecionadaId) === Number(item.id)) {
        if (componenteValido(componentePrincipal)) {
          selecionarComponente(componentePrincipal);
        }
        return;
      }
      selecionarMaquina(item.id);
    });

    li.append(botao);
    return li;
  }

  function renderizarPaginacaoFrota(totalItens, totalPaginas) {
    if (!fleetPagination) return;
    if (totalItens <= ITENS_POR_PAGINA) {
      fleetPagination.hidden = true;
      return;
    }
    fleetPagination.hidden = false;
    const inicio = (paginaFrota - 1) * ITENS_POR_PAGINA + 1;
    const fim = Math.min(totalItens, paginaFrota * ITENS_POR_PAGINA);
    fleetPageInfo.textContent = inicio + "-" + fim + " de " + totalItens + " (" + paginaFrota + "/" + totalPaginas + ")";
    btnFleetPrev.disabled = paginaFrota <= 1;
    btnFleetNext.disabled = paginaFrota >= totalPaginas;
  }

  function renderizarFrota(ranking, selecionadaId) {
    fleetList.replaceChildren();
    const lista = ranking || [];
    if (!lista.length) {
      rankingMeta.textContent = "0 servidores";
      renderizarPaginacaoFrota(0, 1);
      const itemVazio = document.createElement("li");
      itemVazio.className = "text-muted";
      itemVazio.textContent = "Nenhuma máquina encontrada.";
      fleetList.append(itemVazio);
      return;
    }

    let emAlerta = 0;
    for (let i = 0; i < lista.length; i++) {
      if (lista[i].estado === "RISCO_ALTO" || lista[i].estado === "ATENCAO") {
        emAlerta += 1;
      }
    }
    rankingMeta.textContent = emAlerta + " EM ALERTA · " + lista.length + " SERVIDORES";

    const totalPaginas = Math.max(1, Math.ceil(lista.length / ITENS_POR_PAGINA));
    if (paginaFrota > totalPaginas) {
      paginaFrota = totalPaginas;
    }
    if (paginaFrota < 1) {
      paginaFrota = 1;
    }

    const inicio = (paginaFrota - 1) * ITENS_POR_PAGINA;
    const fim = Math.min(lista.length, inicio + ITENS_POR_PAGINA);
    for (let i = inicio; i < fim; i++) {
      fleetList.append(criarItemFrota(lista[i], selecionadaId));
    }
    renderizarPaginacaoFrota(lista.length, totalPaginas);
  }

  function sincronizarAbasComponente(nome) {
    const botoes = document.querySelectorAll("[data-comp-tab]");
    for (let i = 0; i < botoes.length; i++) {
      const botao = botoes[i];
      const ativo = botao.dataset.compTab === nome;
      botao.classList.toggle("is-active", ativo);
      botao.setAttribute("aria-pressed", String(ativo));
    }
  }

  function selecionarComponente(nome) {
    componenteAtivo = nome;
    sincronizarAbasComponente(nome);
    renderizarGrafico();
  }

  function renderizarSaudeCard(selecionada) {
    const saude = calcularSaudeServidor(selecionada);

    if (saudeCardSub) {
      if (selecionada && selecionada.hostname) {
        const strongHost = document.createElement("strong");
        strongHost.textContent = selecionada.hostname;
        saudeCardSub.textContent = "";
        saudeCardSub.appendChild(document.createTextNode("Nota geral de "));
        saudeCardSub.appendChild(strongHost);
        saudeCardSub.appendChild(document.createTextNode(" (CPU, RAM e Disco)"));
      } else {
        saudeCardSub.textContent = "Nota geral da máquina (CPU, RAM e Disco)";
      }
    }

    if (gaugeArc) {
      let percentual = 0;
      if (saude.nota !== null) {
        percentual = limitarPercentual(saude.nota);
      }
      const offset = GAUGE_ARC_LENGTH * (1 - percentual / 100);
      gaugeArc.style.strokeDashoffset = offset.toFixed(2);
      gaugeArc.setAttribute("class", "insights2-gauge__fill insights2-gauge__fill--" + saude.faixa);
    }

    if (gaugeScore) {
      if (saude.nota !== null) {
        gaugeScore.textContent = String(saude.nota);
      } else {
        gaugeScore.textContent = "--";
      }
    }

    if (gaugeBadge) {
      gaugeBadge.className = classeBadgeSaude(saude.faixa);
      gaugeBadge.textContent = saude.rotulo;
    }

    if (saudeCardMeta) {
      if (!selecionada || saude.nota === null) {
        saudeCardMeta.textContent = saude.rotulo;
      } else if (saude.totalDesconto > 0) {
        saudeCardMeta.textContent = "Desconto: -" + saude.totalDesconto + " pts";
      } else {
        saudeCardMeta.textContent = "Sem descontos";
      }
    }

    if (saudeBreakdown) {
      const ordem = ["CPU", "Memória", "Disco"];
      for (let i = 0; i < ordem.length; i++) {
        const nome = ordem[i];
        const linha = saudeBreakdown.querySelector('[data-breakdown="' + nome + '"]');
        if (!linha) continue;

        const rec = selecionada && selecionada.recursos && selecionada.recursos[nome];
        let descInfo = null;
        if (selecionada && saude.nota !== null && saude.descontos) {
          descInfo = saude.descontos[nome] || calcularDescontoRecurso(null, false);
        }
        const detEl = linha.querySelector('[data-bd-detail="' + nome + '"]');
        const ptsEl = linha.querySelector('[data-bd-pts="' + nome + '"]');

        if (detEl) {
          if (!selecionada || saude.nota === null) {
            detEl.textContent = saude.rotulo;
          } else if (rec && rec.uso_atual !== null && rec.uso_atual !== undefined) {
            if (descInfo && descInfo.motivos.length > 0) {
              detEl.textContent = descInfo.motivos.join(" · ");
            } else {
              detEl.textContent = "Faixa segura (< 70%)";
            }
          } else {
            detEl.textContent = "Sem leitura recente";
          }
        }

        if (ptsEl) {
          if (!selecionada || saude.nota === null) {
            ptsEl.className = "insights2-bd-pts insights2-bd-pts--neutral";
            ptsEl.textContent = "--";
          } else if (descInfo && descInfo.desconto > 0) {
            ptsEl.className = "insights2-bd-pts insights2-bd-pts--" + descInfo.severidade;
            ptsEl.textContent = "-" + descInfo.desconto + " pts";
          } else {
            ptsEl.className = "insights2-bd-pts insights2-bd-pts--ok";
            ptsEl.textContent = "0 pts";
          }
        }
      }
    }
  }

  function montarDadosDoGrafico(historico, projecao, limite) {
    const rotulos = [];
    const dadosHistorico = [];
    const dadosProjecao = [];
    const dadosLimite = [];
    const raiosPontoProjecao = [];

    for (let i = 0; i < historico.length; i++) {
      rotulos.push(formatarHora(historico[i].minuto));
      dadosHistorico.push(historico[i].valor);
      dadosLimite.push(limite);
    }

    for (let i = 1; i < projecao.length; i++) {
      rotulos.push(formatarHora(projecao[i].minuto));
      dadosHistorico.push(null);
      dadosLimite.push(limite);
    }

    // A projeção repete o último ponto real para ligar a linha sólida à linha tracejada sem lacuna.
    for (let i = 0; i < Math.max(0, historico.length - 1); i++) {
      dadosProjecao.push(null);
      raiosPontoProjecao.push(0);
    }

    if (projecao.length) {
      dadosProjecao.push(historico[historico.length - 1].valor);
      raiosPontoProjecao.push(5);
      for (let i = 1; i < projecao.length; i++) {
        dadosProjecao.push(projecao[i].valor);
        raiosPontoProjecao.push(0);
      }
    }

    return {
      rotulos: rotulos,
      dadosHistorico: dadosHistorico,
      dadosProjecao: dadosProjecao,
      dadosLimite: dadosLimite,
      raiosPontoProjecao: raiosPontoProjecao
    };
  }

  function montarFeedbackGrafico(recurso, projecao, componente, limite, ultimoMinuto) {
    if (!recurso) {
      return "Previsão calculada automaticamente conforme o uso recente.";
    }
    let usoTexto = "";
    if (recurso.uso_atual !== null && recurso.uso_atual !== undefined && !Number.isNaN(Number(recurso.uso_atual))) {
      usoTexto = `${Number(recurso.uso_atual).toFixed(1)}%`;
    }
    if (recurso.estado === "SEM_SINAL") {
      return `${componente}: sem sinal do coletor há mais de 30s. Previsão de 2h pausada.`;
    }
    if (projecao.length === 0) {
      const progresso = String(recurso.diagnostico || "").match(/\(\d+\/\d+\s*min\)/);
      let avisoBase = "Previsão de 2h disponível após 10 min de coleta.";
      if (progresso) {
        avisoBase = `Previsão de 2h disponível após 10 min de coleta ${progresso[0]}.`;
      }
      if (recurso.estado === "RISCO_ALTO" && usoTexto) {
        return `${componente} está em ${usoTexto} agora e já ultrapassou o limite de ${limite}%. ${avisoBase}`;
      }
      if (usoTexto) {
        return `${componente} está em ${usoTexto} agora. ${avisoBase}`;
      }
      return avisoBase;
    }

    const taxaTexto = formatarTaxa(recurso.taxa_hora);
    const prazoTexto = formatarPrazo(recurso.minutos_restantes, recurso.estado);
    if (recurso.minutos_restantes === 0 && usoTexto) {
      return `${componente} está em ${usoTexto} agora e já ultrapassou o limite de ${limite}%.`;
    }
    if ((recurso.estado === "RISCO_ALTO" || recurso.estado === "ATENCAO") && usoTexto) {
      if (recurso.minutos_restantes !== null && recurso.minutos_restantes !== undefined && Number(recurso.minutos_restantes) > 0) {
        const horarioRuptura = calcularHorarioRuptura(ultimoMinuto, recurso.minutos_restantes);
        if (horarioRuptura) {
          return `${componente} está em ${usoTexto} agora (${taxaTexto}). Nesse ritmo, atinge o limite de ${limite}% às ${horarioRuptura} (${prazoTexto}).`;
        }
        return `${componente} está em ${usoTexto} agora (${taxaTexto}). Nesse ritmo, atinge o limite de ${limite}% em ${prazoTexto}.`;
      }
      return `${componente} está em ${usoTexto} agora (${taxaTexto}). ${recurso.diagnostico || ""}`.trim();
    }
    if (usoTexto) {
      return `${componente} está em ${usoTexto} agora (${taxaTexto}). Sem previsão de atingir o limite de ${limite}% nas próximas 2h.`;
    }
    return recurso.diagnostico || "";
  }

  function criarPluginDivisorAgora() {
    return {
      id: "divisorAgora",
      beforeDatasetsDraw: function (grafico) {
        if (indiceTransicaoAtual < 0) {
          return;
        }
        const escalaX = grafico.scales.x;
        const area = grafico.chartArea;
        if (!escalaX || !area) {
          return;
        }
        const x = escalaX.getPixelForValue(indiceTransicaoAtual);
        if (Number.isNaN(x)) {
          return;
        }

        const contexto = grafico.ctx;
        contexto.save();

        contexto.strokeStyle = "rgba(184, 194, 204, 0.45)";
        contexto.lineWidth = 1;
        contexto.setLineDash([4, 4]);
        contexto.beginPath();
        contexto.moveTo(x, area.top);
        contexto.lineTo(x, area.bottom);
        contexto.stroke();
        contexto.setLineDash([]);

        contexto.fillStyle = "#b8c2cc";
        contexto.font = "500 11px 'Space Grotesk', sans-serif";
        contexto.textBaseline = "top";
        if (x > area.right - 52) {
          contexto.textAlign = "right";
          contexto.fillText("Agora", x - 6, area.top + 6);
        } else {
          contexto.textAlign = "left";
          contexto.fillText("Agora", x + 6, area.top + 6);
        }

        contexto.restore();
      }
    };
  }

  function criarOpcoesGrafico() {
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#10161F",
          borderColor: "rgba(184,194,204,0.24)",
          borderWidth: 1,
          titleColor: "#FFFFFF",
          bodyColor: "#EAF0F6",
          padding: 10,
          filter: function (item) {
            return item.parsed.y !== null;
          },
          callbacks: {
            title: function (itens) {
              if (!itens.length) {
                return "";
              }
              const rotulo = itens[0].label;
              const indice = itens[0].dataIndex;
              if (indiceTransicaoAtual >= 0 && indice === indiceTransicaoAtual) {
                return `${rotulo} (agora)`;
              }
              if (indiceTransicaoAtual >= 0 && indice > indiceTransicaoAtual) {
                return `${rotulo} (previsão)`;
              }
              return `${rotulo} (real)`;
            },
            label: function (context) {
              return `${context.dataset.label}: ${Number(context.parsed.y).toFixed(1)}%`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: "rgba(184,194,204,0.65)",
            autoSkip: true,
            autoSkipPadding: 12,
            includeBounds: true,
            maxTicksLimit: 7,
            maxRotation: 0
          }
        },
        y: {
          min: 0,
          max: 100,
          grid: { color: "rgba(184,194,204,0.07)" },
          ticks: {
            color: "rgba(184,194,204,0.65)",
            callback: function (valor) {
              return `${valor}%`;
            }
          }
        }
      }
    };
  }

  function limparGrafico() {
    indiceTransicaoAtual = -1;
    if (chart) {
      chart.destroy();
      chart = null;
    }
  }

  function renderizarGrafico() {
    if (!ultimoPayload || !ultimoPayload.selecionada) {
      limparGrafico();
      chartFeedback.textContent = "Selecione um servidor para visualizar o histórico e a previsão.";
      return;
    }

    const historico = (ultimoPayload.series && ultimoPayload.series[componenteAtivo]) || [];
    const projecao = (ultimoPayload.projecoes && ultimoPayload.projecoes[componenteAtivo]) || [];
    const recurso = ultimoPayload.selecionada.recursos && ultimoPayload.selecionada.recursos[componenteAtivo];
    const limite = lerLimiteAlerta(recurso);
    if (legendLimite) {
      legendLimite.textContent = `Limite de alerta (${limite}%)`;
    }

    if (!historico.length) {
      limparGrafico();
      chartSubtitulo.textContent = "Aguardando mais dados";
      chartFeedback.textContent = `Sem capturas recentes de ${componenteAtivo} nas últimas 3 horas.`;
      return;
    }

    const canvas = document.querySelector("#insights-chart");
    if (typeof Chart === "undefined" || !canvas) {
      chartFeedback.textContent = "Não foi possível inicializar o gráfico na tela.";
      return;
    }

    const seriesGrafico = montarDadosDoGrafico(historico, projecao, limite);
    if (projecao.length > 0) {
      indiceTransicaoAtual = historico.length - 1;
    } else {
      indiceTransicaoAtual = -1;
    }

    if (chart) {
      chart.data.labels = seriesGrafico.rotulos;
      chart.data.datasets[0].data = seriesGrafico.dadosHistorico;
      chart.data.datasets[1].data = seriesGrafico.dadosProjecao;
      chart.data.datasets[1].pointRadius = seriesGrafico.raiosPontoProjecao;
      chart.data.datasets[2].data = seriesGrafico.dadosLimite;
      chart.update("none");
    } else {
      chart = new Chart(canvas, {
        type: "line",
        data: {
          labels: seriesGrafico.rotulos,
          datasets: [
            {
              label: "Uso real",
              data: seriesGrafico.dadosHistorico,
              borderColor: "#00aeef",
              backgroundColor: "rgba(0,174,239,0.16)",
              fill: true,
              tension: 0.2,
              borderWidth: 2,
              pointRadius: 0
            },
            {
              label: "Previsão",
              data: seriesGrafico.dadosProjecao,
              borderColor: "#5b8def",
              borderDash: [6, 5],
              fill: false,
              tension: 0.1,
              borderWidth: 2,
              pointRadius: seriesGrafico.raiosPontoProjecao,
              pointHoverRadius: 5,
              pointBackgroundColor: "#5b8def",
              pointBorderColor: "#151c26",
              pointBorderWidth: 2
            },
            {
              label: "Limite de alerta",
              data: seriesGrafico.dadosLimite,
              borderColor: "#f2b84b",
              borderDash: [6, 5],
              fill: false,
              borderWidth: 1.5,
              pointRadius: 0
            }
          ]
        },
        options: criarOpcoesGrafico(),
        plugins: [criarPluginDivisorAgora()]
      });
    }

    const ultimoMinuto = historico[historico.length - 1].minuto;
    const conf = ultimoPayload.confianca && ultimoPayload.confianca[componenteAtivo];
    if (conf && conf.r2 !== null && conf.r2 !== undefined) {
      const r2Texto = Number(conf.r2).toFixed(2).replace(".", ",");
      if (conf.nivel === "ALTA") {
        chartSubtitulo.textContent = "Previsão confiável (R² " + r2Texto + ")";
      } else if (conf.nivel === "MEDIA") {
        chartSubtitulo.textContent = "Tendência moderada (R² " + r2Texto + ")";
      } else {
        chartSubtitulo.textContent = "Uso oscilante (R² " + r2Texto + ")";
      }
    } else {
      chartSubtitulo.textContent = "Aguardando mais dados";
    }
    chartFeedback.textContent = montarFeedbackGrafico(recurso, projecao, componenteAtivo, limite, ultimoMinuto);
  }

  async function carregar() {
    if (!empresaId) {
      diagnosticoLista.replaceChildren();
      adicionarAlerta(diagnosticoLista, "Sessão expirada", "Faça login para consultar os insights preditivos.", "warning");
      return;
    }
    if (carregando) {
      recarregarPendente = true;
      return;
    }
    carregando = true;
    try {
      const parametros = new URLSearchParams();
      if (maquinaSelecionadaId) {
        parametros.set("maquinaId", maquinaSelecionadaId);
      }
      let sufixo = "";
      if (parametros.toString()) {
        sufixo = "?" + parametros.toString();
      }

      const resposta = await fetch(`/monitoramento/preditiva/${encodeURIComponent(empresaId)}${sufixo}`, { signal: AbortSignal.timeout(10000) });
      let dados = null;
      try {
        dados = await resposta.json();
      } catch (erroJson) {
        dados = null;
      }
      if (!resposta.ok) {
        let mensagemErro = `Não foi possível carregar os insights (HTTP ${resposta.status}).`;
        if (dados && dados.mensagem) {
          mensagemErro = dados.mensagem;
        }
        throw new Error(mensagemErro);
      }
      if (!dados) {
        throw new Error("Resposta inválida do servidor.");
      }
      if (recarregarPendente) {
        return;
      }

      ultimoPayload = dados;
      if (dados.selecionada) {
        maquinaSelecionadaId = dados.selecionada.id;
      } else {
        maquinaSelecionadaId = null;
      }
      if (focarComponentePrincipal && dados.selecionada && componenteValido(dados.selecionada.componente_principal)) {
        componenteAtivo = dados.selecionada.componente_principal;
      }
      focarComponentePrincipal = false;

      preencherSelect(dados.ranking || [], maquinaSelecionadaId);
      renderizarFrota(dados.ranking, maquinaSelecionadaId);
      renderizarDiagnostico(dados.selecionada);
      renderizarSaudeCard(dados.selecionada);
      renderizarKpisPreditivas();
      sincronizarAbasComponente(componenteAtivo);
      renderizarGrafico();
      atualizarDisponibilidadeRelatorio();
    } catch (erro) {
      diagnosticoLista.replaceChildren();
      adicionarAlerta(diagnosticoLista, "Erro ao carregar", erro.message, "warning");
      chartFeedback.textContent = erro.message;
      if (!ultimoPayload) {
        const erroFrota = document.createElement("li");
        erroFrota.className = "text-muted";
        erroFrota.textContent = "Não foi possível carregar os dados.";
        fleetList.replaceChildren(erroFrota);

        renderizarSaudeCard(null);
        btnSlack.disabled = true;
      }
    } finally {
      carregando = false;
      if (recarregarPendente) {
        recarregarPendente = false;
        carregar();
      }
    }
  }

  select.addEventListener("change", function () {
    paginaFrota = 1;
    selecionarMaquina(select.value);
  });

  if (btnFleetPrev) {
    btnFleetPrev.addEventListener("click", function () {
      if (paginaFrota > 1 && ultimoPayload) {
        paginaFrota -= 1;
        renderizarFrota(ultimoPayload.ranking || [], maquinaSelecionadaId);
      }
    });
  }

  if (btnFleetNext) {
    btnFleetNext.addEventListener("click", function () {
      if (ultimoPayload) {
        paginaFrota += 1;
        renderizarFrota(ultimoPayload.ranking || [], maquinaSelecionadaId);
      }
    });
  }

  const abasComponentes = document.querySelectorAll("[data-comp-tab]");
  for (let i = 0; i < abasComponentes.length; i++) {
    abasComponentes[i].addEventListener("click", function () {
      selecionarComponente(this.dataset.compTab);
      renderizarKpisPreditivas();
    });
  }

  function fecharModalLegenda() {
    if (!modalLegenda) return;
    if (typeof modalLegenda.close === "function") {
      modalLegenda.close();
    } else {
      modalLegenda.removeAttribute("open");
    }
  }

  if (btnLegenda && modalLegenda) {
    btnLegenda.addEventListener("click", function () {
      if (typeof modalLegenda.showModal === "function") {
        modalLegenda.showModal();
      } else {
        modalLegenda.setAttribute("open", "");
      }
    });
  }

  if (btnFecharLegenda && modalLegenda) {
    btnFecharLegenda.addEventListener("click", fecharModalLegenda);
  }

  if (modalLegenda) {
    modalLegenda.addEventListener("click", function (evento) {
      if (evento.target === modalLegenda) {
        fecharModalLegenda();
      }
    });
  }

  btnSlack.addEventListener("click", async function () {
    if (!empresaId || !maquinaSelecionadaId || enviandoSlack) return;
    enviandoSlack = true;
    btnSlack.disabled = true;
    definirFeedbackSlack("Enviando alerta para o Slack...", "");
    try {
      const resposta = await fetch("/monitoramento/preditiva/slack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ empresaId: Number(empresaId), maquinaId: Number(maquinaSelecionadaId) })
      });
      const dados = await resposta.json();
      if (!resposta.ok) {
        let mensagemErro = "Não foi possível acionar o Slack.";
        if (dados.mensagem) {
          mensagemErro = dados.mensagem;
        }
        throw new Error(mensagemErro);
      }
      definirFeedbackSlack(dados.mensagem, "ok");
    } catch (erro) {
      definirFeedbackSlack(erro.message, "erro");
    } finally {
      enviandoSlack = false;
      renderizarDiagnostico(ultimoPayload && ultimoPayload.selecionada);
    }
  });

  const reportDialog = document.querySelector("#report-dialog");
  const exportReport = document.querySelector("#export-report");
  const downloadReport = document.querySelector("#download-report");
  const reportFeedback = document.querySelector("#report-feedback");
  const reportComponent = document.querySelector("#report-component");
  const reportIncludeFleet = document.querySelector("#report-include-fleet");
  let closeReportButtons = [];
  if (reportDialog) {
    closeReportButtons = reportDialog.querySelectorAll("[data-close-report]");
  }
  let reportDestinations = [];
  if (reportDialog) {
    reportDestinations = reportDialog.querySelectorAll('[name="report-destination"]');
  }
  let reportBusy = false;
  let reportSelection = null;

  function formatarDataExata(isoStr) {
    const d = new Date(isoStr);
    if (Number.isFinite(+d)) {
      return d.toLocaleString("pt-BR");
    }
    return "-";
  }

  function formatarMoedaBrl(valor) {
    if (valor === null || valor === undefined || !Number.isFinite(Number(valor))) {
      return "Indisponível";
    }
    return new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: "BRL",
      maximumFractionDigits: 0
    }).format(Number(valor));
  }

  function renderizarKpisPreditivas() {
    if (!ultimoPayload || !ultimoPayload.selecionada) {
      return;
    }
    const selecionada = ultimoPayload.selecionada;

    let emAlerta = 0;
    const frota = ultimoPayload.ranking || [];
    for (let i = 0; i < frota.length; i++) {
      const estadoMaquina = frota[i].estado;
      if (estadoMaquina === "RISCO_ALTO" || estadoMaquina === "ATENCAO") {
        emAlerta += 1;
      }
    }
    const totalServidores = frota.length;
    let resumoFrota = "Frota estável (" + totalServidores + " servidores)";
    if (emAlerta > 0) {
      resumoFrota = emAlerta + " de " + totalServidores + " servidores em alerta";
    }

    const rec = selecionada.recursos && selecionada.recursos[componenteAtivo];
    const limite = lerLimiteAlerta(rec);
    let usoAtual = null;
    if (rec && rec.uso_atual !== null && rec.uso_atual !== undefined && !Number.isNaN(Number(rec.uso_atual))) {
      usoAtual = Number(rec.uso_atual);
    }

    let taxaTexto = "Taxa estável";
    if (rec && rec.taxa_hora !== null && rec.taxa_hora !== undefined && !Number.isNaN(Number(rec.taxa_hora))) {
      const taxaValor = Number(rec.taxa_hora);
      if (Math.abs(taxaValor) < 0.05) {
        taxaTexto = "0,0%/h";
      } else {
        let sinalTaxa = "";
        if (taxaValor > 0) {
          sinalTaxa = "+";
        }
        taxaTexto = sinalTaxa + taxaValor.toFixed(1).replace(".", ",") + "%/h";
      }
    }

    if (kpiPrazoValor && kpiPrazoDetalhe) {
      kpiPrazoValor.classList.remove("kpi__value--ok", "kpi__value--warning", "kpi__value--danger");
      if (selecionada.estado === "SEM_SINAL" || usoAtual === null) {
        kpiPrazoValor.textContent = "Sem sinal";
        kpiPrazoDetalhe.textContent = resumoFrota;
      } else if (usoAtual >= limite) {
        kpiPrazoValor.textContent = "Limite atingido";
        kpiPrazoValor.classList.add("kpi__value--danger");
        kpiPrazoDetalhe.textContent = componenteAtivo + " em " + usoAtual.toFixed(1).replace(".", ",") + "% · " + resumoFrota;
      } else {
        let valorPrazo = "Sem risco (+2h)";
        let classePrazo = "kpi__value--ok";
        const min80 = calcularEta80Min(rec);
        if (min80 !== null && min80 <= 120) {
          const prazoFmt = formatarPrazo(Math.max(1, min80), rec.estado, false);
          if (prazoFmt !== "Sem risco" && prazoFmt !== "Atingido") {
            valorPrazo = prazoFmt;
            classePrazo = "kpi__value--warning";
            if (min80 <= 60) {
              classePrazo = "kpi__value--danger";
            }
          }
        }
        kpiPrazoValor.textContent = valorPrazo;
        kpiPrazoValor.classList.add(classePrazo);
        kpiPrazoDetalhe.textContent = resumoFrota;
      }
    }

    if (kpiProjecaoValor && kpiProjecaoDetalhe) {
      kpiProjecaoValor.classList.remove("kpi__value--ok", "kpi__value--warning", "kpi__value--danger");
      if (selecionada.estado === "SEM_SINAL" || usoAtual === null) {
        kpiProjecaoValor.textContent = "Sem leitura";
        kpiProjecaoDetalhe.textContent = "Aguardando telemetria do servidor";
      } else {
        let valorProj = null;
        const listaProjecao = ultimoPayload.projecoes && ultimoPayload.projecoes[componenteAtivo];
        if (Array.isArray(listaProjecao) && listaProjecao.length > 0) {
          const ultimoPonto = listaProjecao[listaProjecao.length - 1];
          if (ultimoPonto && ultimoPonto.valor !== null && ultimoPonto.valor !== undefined && !Number.isNaN(Number(ultimoPonto.valor))) {
            valorProj = Number(ultimoPonto.valor);
          }
        }
        if (valorProj === null) {
          let taxaNum = 0;
          if (rec && rec.taxa_hora !== null && rec.taxa_hora !== undefined && !Number.isNaN(Number(rec.taxa_hora))) {
            taxaNum = Number(rec.taxa_hora);
          }
          valorProj = Math.max(0, Math.min(100, usoAtual + taxaNum * 2));
        }
        kpiProjecaoValor.textContent = valorProj.toFixed(1).replace(".", ",") + "%";
        let classeProjecao = "kpi__value--ok";
        if (valorProj >= limite) {
          classeProjecao = "kpi__value--danger";
        } else if (valorProj >= limite - 10) {
          classeProjecao = "kpi__value--warning";
        }
        kpiProjecaoValor.classList.add(classeProjecao);

        let taxaHora = null;
        if (rec && rec.taxa_hora !== null && rec.taxa_hora !== undefined && !Number.isNaN(Number(rec.taxa_hora))) {
          taxaHora = Number(rec.taxa_hora);
        }
        let detalheProjecao = "";
        if (taxaHora === null) {
          detalheProjecao = "Ritmo estável nas últimas horas";
        } else if (taxaHora >= 0.5) {
          detalheProjecao = "Subindo +" + taxaHora.toFixed(1).replace(".", ",") + "%/h";
        } else if (taxaHora <= -0.5) {
          detalheProjecao = "Aliviando " + taxaHora.toFixed(1).replace(".", ",") + "%/h";
        } else {
          detalheProjecao = "Ritmo estável (" + taxaTexto + ")";
        }
        kpiProjecaoDetalhe.textContent = detalheProjecao;
      }
    }

    if (kpiMargemValor && kpiMargemDetalhe) {
      kpiMargemValor.classList.remove("kpi__value--ok", "kpi__value--warning", "kpi__value--danger");
      if (usoAtual === null) {
        kpiMargemValor.textContent = "Sem leitura";
        kpiMargemDetalhe.textContent = "Aguardando telemetria do servidor";
      } else {
        const margem = Math.round((limite - usoAtual) * 10) / 10;
        let valorMargem = "";
        let classeMargem = "";
        if (usoAtual >= limite) {
          valorMargem = Math.abs(margem).toFixed(1).replace(".", ",") + " p.p. acima";
          classeMargem = "kpi__value--danger";
        } else if (margem <= 10) {
          valorMargem = margem.toFixed(1).replace(".", ",") + " p.p. de folga";
          classeMargem = "kpi__value--warning";
        } else {
          valorMargem = margem.toFixed(1).replace(".", ",") + " p.p. de folga";
          classeMargem = "kpi__value--ok";
        }
        kpiMargemValor.textContent = valorMargem;
        kpiMargemValor.classList.add(classeMargem);

        const exposicao = selecionada.exposicao_24h || {};
        const minRisco = obterNumeroOuZero(exposicao.minutos_em_risco);
        const alertas24 = obterNumeroOuZero(exposicao.alertas_24h);
        if (minRisco > 0) {
          let textoExposicao = "Exposição 24h: " + formatarHorasMinutos(minRisco) + " acima de " + Math.round(limite) + "%";
          if (alertas24 >= 3 || (minRisco >= 15 && alertas24 >= 2)) {
            textoExposicao += " · Reincidente";
          }
          kpiMargemDetalhe.textContent = textoExposicao;
        } else {
          kpiMargemDetalhe.textContent = "Sem estouro nas últimas 24h";
        }
      }
    }
  }

  function textoImpactoCenario(item, cenarioAtual, valorHoraBrl) {
    const moeda = formatarMoedaBrl(valorHoraBrl);
    const atualEmRisco = cenarioAtual && (cenarioAtual.estado === "RISCO_ALTO" || cenarioAtual.estado === "ATENCAO");
    const folga = Math.round((item.limite_alerta - item.uso_projetado) * 10) / 10;

    if (item.ehAtual) {
      if (atualEmRisco && valorHoraBrl) {
        return { texto: "Custo estimado se parar: " + moeda + "/h", classe: "insights-sim-impact--warn" };
      }
      return { texto: "Operação dentro da margem segura", classe: "" };
    }

    if (item.id === "preventiva") {
      if (atualEmRisco && item.estado === "SAUDAVEL" && valorHoraBrl) {
        return { texto: "Evita " + moeda + "/h de parada", classe: "insights-sim-impact--saving" };
      }
      if (folga > 0) {
        return { texto: "Amplia folga para " + folga.toFixed(1).replace(".", ",") + " p.p. até o alerta", classe: "insights-sim-impact--saving" };
      }
      return { texto: "Reduz carga em 20%, mas segue acima do alerta", classe: "insights-sim-impact--warn" };
    }

    if (!atualEmRisco && (item.estado === "RISCO_ALTO" || item.estado === "ATENCAO") && valorHoraBrl) {
      return { texto: "Entra em risco: " + moeda + "/h se parar", classe: "insights-sim-impact--warn" };
    }
    if (atualEmRisco && item.estado === "RISCO_ALTO") {
      const aumento = Math.round((item.uso_projetado - cenarioAtual.uso_projetado) * 10) / 10;
      if (aumento > 0) {
        return { texto: "Acelera sobrecarga (+" + aumento.toFixed(1).replace(".", ",") + " p.p. de carga)", classe: "insights-sim-impact--danger" };
      }
      return { texto: "Mantém saturação máxima (100%)", classe: "insights-sim-impact--danger" };
    }
    return { texto: "Suporta o pico sem atingir o alerta", classe: "" };
  }

  function preencherModalCenarios() {
    if (!ultimoPayload || !ultimoPayload.selecionada) {
      return;
    }
    const sel = ultimoPayload.selecionada;
    const rec = sel.recursos && sel.recursos[componenteAtivo];
    const ctx = contextoOperacional || {};
    const sla = ctx.risco_sla || {};

    if (scenarioMeta) {
      let textoMeta = sel.hostname + " · " + componenteAtivo;
      if (rec && rec.uso_atual !== null && rec.uso_atual !== undefined) {
        textoMeta += " ATUAL: " + Number(rec.uso_atual).toFixed(1).replace(".", ",") + "%";
      }
      textoMeta += " · LIMITE: " + lerLimiteAlerta(rec) + "%";
      if (sla.cotacao_ptax) {
        textoMeta += " · PTAX R$ " + Number(sla.cotacao_ptax).toFixed(2).replace(".", ",") + "/US$";
      }
      scenarioMeta.textContent = textoMeta;
    }

    if (scenarioContext) {
      const partes = [];
      if (ctx.aeroporto) {
        if (ctx.aeroporto.cidade && ctx.aeroporto.iata) {
          partes.push("Aeroporto " + ctx.aeroporto.cidade + " (" + ctx.aeroporto.iata + ")");
        } else if (ctx.aeroporto.iata) {
          partes.push("Aeroporto " + ctx.aeroporto.iata);
        }
      }
      if (ctx.clima && ctx.clima.disponivel) {
        let textoClima = ctx.clima.condicao_humana || "Operação normal";
        if (ctx.clima.temperatura_c !== null && ctx.clima.temperatura_c !== undefined) {
          textoClima += " (" + ctx.clima.temperatura_c + "°C)";
        }
        partes.push(textoClima);
      }
      if (ctx.feriado && ctx.feriado.disponivel && ctx.feriado.nome) {
        if (ctx.feriado.dias_restantes === 0) {
          partes.push("Feriado hoje: " + ctx.feriado.nome);
        } else if (ctx.feriado.dias_restantes === 1) {
          partes.push("Feriado amanhã: " + ctx.feriado.nome);
        } else {
          partes.push("Próximo feriado: " + ctx.feriado.nome + " em " + ctx.feriado.dias_restantes + " dias");
        }
      }
      scenarioContext.textContent = partes.join(" · ");
    }

    if (scenarioTableBody) {
      scenarioTableBody.replaceChildren();
      const cenarios = simularCenariosMaquina(sel, componenteAtivo, ctx);
      if (!cenarios.length) {
        const trVazio = document.createElement("tr");
        const tdVazio = document.createElement("td");
        tdVazio.colSpan = 4;
        tdVazio.className = "text-muted";
        tdVazio.textContent = "Sem leitura recente de " + componenteAtivo + " para simular cenários.";
        trVazio.append(tdVazio);
        scenarioTableBody.append(trVazio);
      } else {
        const cenarioAtual = cenarios[0];
        let valorHoraBrl = null;
        if (sla.valor_hora_brl !== null && sla.valor_hora_brl !== undefined) {
          valorHoraBrl = Number(sla.valor_hora_brl);
        }

        for (let i = 0; i < cenarios.length; i++) {
          const item = cenarios[i];
          const tr = document.createElement("tr");

          const tdNome = document.createElement("td");
          const strongNome = document.createElement("strong");
          strongNome.textContent = item.nome;
          tdNome.append(strongNome);
          if (item.ehAtual) {
            const tag = document.createElement("span");
            tag.className = "insights-scenario-tag";
            tag.textContent = "Atual";
            tdNome.append(tag);
          }

          const tdUso = document.createElement("td");
          const strongUso = document.createElement("strong");
          strongUso.textContent = item.uso_projetado.toFixed(1).replace(".", ",") + "%";
          tdUso.append(strongUso);
          const subUso = document.createElement("span");
          subUso.className = "insights-scenario-sub";
          const margem = Math.round((item.limite_alerta - item.uso_projetado) * 10) / 10;
          if (margem > 0) {
            subUso.textContent = margem.toFixed(1).replace(".", ",") + " p.p. até o alerta";
          } else {
            subUso.textContent = "Acima do limite de alerta";
          }
          tdUso.append(subUso);

          const tdPrazo = document.createElement("td");
          if (item.minutos_restantes === 0) {
            tdPrazo.textContent = "Já atingiu o alerta";
          } else if (item.minutos_restantes !== null) {
            tdPrazo.textContent = formatarPrazo(item.minutos_restantes, item.estado, false);
          } else {
            tdPrazo.textContent = "Sem risco previsto";
          }

          const tdStatus = document.createElement("td");
          const badge = document.createElement("span");
          let classeBadge = "badge badge--success";
          let textoBadge = "Saudável";
          if (item.estado === "RISCO_ALTO") {
            classeBadge = "badge badge--problem";
            textoBadge = "Risco alto";
          } else if (item.estado === "ATENCAO") {
            classeBadge = "badge badge--warning";
            textoBadge = "Atenção";
          }
          badge.className = classeBadge;
          badge.textContent = textoBadge;
          tdStatus.append(badge);

          const impacto = textoImpactoCenario(item, cenarioAtual, valorHoraBrl);
          const spanImpacto = document.createElement("span");
          spanImpacto.className = "insights-sim-impact";
          if (impacto.classe) {
            spanImpacto.classList.add(impacto.classe);
          }
          spanImpacto.textContent = impacto.texto;
          tdStatus.append(spanImpacto);

          tr.append(tdNome, tdUso, tdPrazo, tdStatus);
          scenarioTableBody.append(tr);
        }
      }
    }

    if (scenarioFleetSummary) {
      const frota = ultimoPayload.ranking || [];
      const criticosNoPico = [];
      for (let k = 0; k < frota.length; k++) {
        const maq = frota[k];
        const compAlvo = maq.componente_principal || componenteAtivo;
        const sims = simularCenariosMaquina(maq, compAlvo, ctx);
        for (let s = 0; s < sims.length; s++) {
          if (sims[s].id === "tempestade" && sims[s].estado === "RISCO_ALTO") {
            criticosNoPico.push(maq.hostname);
            break;
          }
        }
      }
      if (criticosNoPico.length > 0) {
        const primeiros = criticosNoPico.slice(0, 3).join(", ");
        scenarioFleetSummary.textContent = "Frota em cenário de pico (+50%): " + criticosNoPico.length + " de " + frota.length + " servidores atingiria risco alto (" + primeiros + ").";
      } else {
        scenarioFleetSummary.textContent = "Frota em cenário de pico (+50%): nenhum servidor atingiria risco alto imediato.";
      }
    }
  }

  function abrirModalCenarios() {
    if (!scenarioDialog || !ultimoPayload || !ultimoPayload.selecionada) {
      return;
    }
    preencherModalCenarios();
    scenarioDialog.showModal();
  }

  async function carregarContextoOperacional() {
    if (!empresaId) {
      return;
    }
    try {
      const resposta = await fetch(`/monitoramento/preditiva-contexto/${encodeURIComponent(empresaId)}`, { signal: AbortSignal.timeout(8000) });
      if (!resposta.ok) {
        return;
      }
      const dados = await resposta.json();
      if (dados) {
        contextoOperacional = dados;
        if (ultimoPayload && ultimoPayload.selecionada) {
          renderizarDiagnostico(ultimoPayload.selecionada);
        }
        if (scenarioDialog && scenarioDialog.open) {
          preencherModalCenarios();
        }
      }
    } catch (erroContexto) {
      // Contexto externo é opcional: falha aqui não bloqueia a dashboard.
    }
  }

  function atualizarDisponibilidadeRelatorio() {
    const habilitado = Boolean(ultimoPayload && ultimoPayload.selecionada && maquinaSelecionadaId);
    if (exportReport) {
      exportReport.disabled = !habilitado;
    }
    if (openScenarioBtn) {
      openScenarioBtn.disabled = !habilitado;
    }
  }

  function sincronizarControlesRelatorio() {
    if (!reportDialog || !downloadReport) return;
    const slack = reportDialog.querySelector('[name="report-destination"]:checked')?.value === "slack";
    downloadReport.textContent = slack ? "Enviar pelo Slack" : "Baixar PDF";
    downloadReport.disabled = reportBusy;
    if (reportComponent) reportComponent.disabled = reportBusy;
    if (reportIncludeFleet) reportIncludeFleet.disabled = reportBusy;
    closeReportButtons.forEach(btn => { btn.disabled = reportBusy; });
    reportDestinations.forEach(input => { input.disabled = reportBusy; });
  }

  function abrirModalRelatorio() {
    if (!reportDialog || !exportReport || exportReport.disabled || reportBusy || !ultimoPayload?.selecionada) return;
    const sel = ultimoPayload.selecionada;
    const destDownload = reportDialog.querySelector('[name="report-destination"][value="download"]');
    if (destDownload) destDownload.checked = true;
    if (reportComponent) reportComponent.value = "TODOS";
    if (reportIncludeFleet) reportIncludeFleet.checked = true;
    sincronizarControlesRelatorio();
    reportSelection = {
      maquinaId: sel.id,
      hostname: sel.hostname || `Máquina #${sel.id}`,
      referencia: new Date().toISOString()
    };
    const machineEl = document.querySelector("#report-machine");
    const refEl = document.querySelector("#report-reference");
    if (machineEl) machineEl.textContent = reportSelection.hostname;
    if (refEl) refEl.textContent = formatarDataExata(reportSelection.referencia);
    if (reportFeedback) reportFeedback.textContent = "";
    reportDialog.showModal();
  }

  async function exportarRelatorioPdf() {
    if (!reportSelection || !downloadReport || downloadReport.disabled) return;
    const snapshot = reportSelection;
    const slack = reportDialog.querySelector('[name="report-destination"]:checked')?.value === "slack";
    const componente = reportComponent ? reportComponent.value : "TODOS";
    const incluirFrota = reportIncludeFleet ? reportIncludeFleet.checked : true;
    reportBusy = true;
    sincronizarControlesRelatorio();
    reportDialog.setAttribute("aria-busy", "true");
    if (reportFeedback) reportFeedback.textContent = slack ? "Gerando e enviando PDF pelo Slack…" : "Gerando PDF…";
    try {
      const resposta = await fetch(`/relatorios/preditiva/${encodeURIComponent(snapshot.maquinaId)}${slack ? "/slack" : ""}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ componente, incluirFrota, referencia: snapshot.referencia })
      });
      if (!resposta.ok) {
        const erro = await resposta.json().catch(() => ({}));
        throw new Error(erro.mensagem || "Não foi possível gerar o relatório.");
      }
      if (slack) {
        const result = await resposta.json().catch(() => null);
        if (!result || result.mensagem !== "Relatório enviado pelo Slack.") {
          throw new Error("Não foi possível confirmar o envio. Confira o canal Slack antes de tentar novamente.");
        }
        if (reportFeedback) reportFeedback.textContent = result.mensagem;
        return;
      }
      if (!resposta.headers.get("content-type")?.includes("application/pdf")) {
        throw new Error("Resposta inválida do servidor.");
      }
      const url = URL.createObjectURL(await resposta.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "relatorio-preditiva.pdf";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      reportDialog.close();
    } catch (erro) {
      if (reportFeedback) {
        reportFeedback.textContent = slack && erro instanceof TypeError
          ? "Falha de comunicação. Confira o canal Slack antes de tentar novamente."
          : erro.message;
      }
    } finally {
      reportBusy = false;
      sincronizarControlesRelatorio();
      reportDialog.removeAttribute("aria-busy");
    }
  }

  if (exportReport) exportReport.addEventListener("click", abrirModalRelatorio);
  if (openScenarioBtn) openScenarioBtn.addEventListener("click", abrirModalCenarios);
  if (btnFecharCenarios && scenarioDialog) {
    btnFecharCenarios.addEventListener("click", function () {
      scenarioDialog.close();
    });
  }
  closeReportButtons.forEach(btn => btn.addEventListener("click", () => { if (!reportBusy && reportDialog) reportDialog.close(); }));
  if (reportDialog) reportDialog.addEventListener("cancel", evento => { if (reportBusy) evento.preventDefault(); });
  if (downloadReport) downloadReport.addEventListener("click", exportarRelatorioPdf);
  reportDestinations.forEach(input => input.addEventListener("change", sincronizarControlesRelatorio));
  atualizarDisponibilidadeRelatorio();

  carregar();
  carregarContextoOperacional();
  setInterval(carregar, 30000);
  setInterval(carregarContextoOperacional, 600000);
})();
