(() => {
  "use strict";

  const empresaId = sessionStorage.EMPRESA_ID;
  const selectMaquina = document.querySelector("#machine-select");
  const feedbackPagina = document.querySelector("#page-feedback");
  const feedbackGrafico = document.querySelector("#chart-feedback");
  const feedbackRegressao = document.querySelector("#regression-feedback");
  const canvas = document.querySelector("#memoria-chart");
  const chaveMaquina = `aeroguard.dashboard.maquina.${empresaId}`;
  const cores = { pontos: "#5b8def", processos: "#c084fc", atencao: "#f2b84b", critico: "#bc0707" };
  let maquinaId = lerMaquinaSalva();
  let periodo = "6h";
  let grafico;
  let carregando = false;
  let carregamentoPendente = false;
  let forcarProximoCarregamento = false;
  let dadosCarregados = false;
  let maquinasCarregadas = false;
  let revisaoSelecao = 0;
  let versaoCaptura = null;
  let versaoConfiguracao = null;
  let snapshotRelatorio = null;
  let selecaoRelatorio = null;
  let relatorioOcupado = false;

  const numero = valor => Number(valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  const percentualCenario = valor => Number(valor).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  const percentual = valor => `${numero(valor)}%`;
  const moeda = valor => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(valor));
  const dataHora = valor => new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" }).format(new Date(valor));
  const dataEixo = valor => {
    const data = new Date(valor);
    return new Intl.DateTimeFormat("pt-BR", periodo === "7d" ? { day: "2-digit", month: "2-digit" } : { hour: "2-digit", minute: "2-digit", hour12: false }).format(data);
  };

  function lerMaquinaSalva() {
    try { return localStorage.getItem(chaveMaquina) || ""; } catch (_) { return ""; }
  }

  function salvarMaquina(id) {
    try {
      if (id) localStorage.setItem(chaveMaquina, id);
      else localStorage.removeItem(chaveMaquina);
    } catch (_) { /* O seletor permanece funcional sem armazenamento local. */ }
  }

  function mostrarErro(mensagem) {
    feedbackPagina.textContent = mensagem;
    feedbackPagina.hidden = false;
  }

  function atualizarTituloMaquina() {
    const opcaoSelecionada = selectMaquina.selectedOptions[0];
    document.querySelector("[data-machine-title]").textContent = opcaoSelecionada
      ? opcaoSelecionada.textContent
      : "Nenhum servidor disponível";
  }

  const dialogoRelatorio = document.querySelector("#report-dialog");
  const dialogoProjecao = document.querySelector("#capacity-projection-dialog");
  const botaoAbrirProjecao = document.querySelector("#open-capacity-projection");
  const botaoFecharProjecao = dialogoProjecao.querySelector("[data-close-projection]");
  const botaoExportar = document.querySelector("#export-report");
  const botaoGerarRelatorio = document.querySelector("#download-report");
  const feedbackRelatorio = document.querySelector("#report-feedback");
  const botoesFecharRelatorio = dialogoRelatorio.querySelectorAll("[data-close-report]");
  const destinosRelatorio = dialogoRelatorio.querySelectorAll('[name="memory-report-destination"]');

  function atualizarDisponibilidadeRelatorio() {
    botaoExportar.disabled = !snapshotRelatorio
      || snapshotRelatorio.maquinaId !== String(maquinaId || "")
      || snapshotRelatorio.periodo !== periodo;
  }

  function sincronizarControlesRelatorio() {
    const slack = dialogoRelatorio.querySelector('[name="memory-report-destination"]:checked')?.value === "slack";
    botaoGerarRelatorio.textContent = slack ? "Enviar pelo Slack" : "Baixar PDF";
    botaoGerarRelatorio.disabled = relatorioOcupado;
    botoesFecharRelatorio.forEach(botao => { botao.disabled = relatorioOcupado; });
    destinosRelatorio.forEach(destino => { destino.disabled = relatorioOcupado; });
  }

  function abrirDialogoRelatorio() {
    if (botaoExportar.disabled || relatorioOcupado) return;
    const destinoDownload = dialogoRelatorio.querySelector('[name="memory-report-destination"][value="download"]');
    destinoDownload.checked = true;
    sincronizarControlesRelatorio();
    selecaoRelatorio = { ...snapshotRelatorio };
    document.querySelector("#report-machine").textContent = selecaoRelatorio.hostname;
    document.querySelector("#report-period").textContent = selecaoRelatorio.periodo;
    document.querySelector("#report-reference").textContent = dataHora(selecaoRelatorio.referencia);
    feedbackRelatorio.textContent = "";
    dialogoRelatorio.showModal();
  }

  async function gerarRelatorio() {
    if (!selecaoRelatorio || botaoGerarRelatorio.disabled) return;
    const snapshot = selecaoRelatorio;
    const slack = dialogoRelatorio.querySelector('[name="memory-report-destination"]:checked')?.value === "slack";
    relatorioOcupado = true;
    sincronizarControlesRelatorio();
    dialogoRelatorio.setAttribute("aria-busy", "true");
    feedbackRelatorio.textContent = slack ? "Gerando e enviando PDF pelo Slack…" : "Gerando PDF…";
    try {
      const parametros = new URLSearchParams({ periodo: snapshot.periodo, referencia: snapshot.referencia });
      const resposta = await fetch(`/memoria/relatorio/${encodeURIComponent(snapshot.maquinaId)}${slack ? "/slack" : ""}?${parametros}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      if (!resposta.ok) {
        const erro = await resposta.json().catch(() => ({}));
        throw new Error(erro.mensagem || "Não foi possível gerar o relatório.");
      }
      if (slack) {
        const resultado = await resposta.json().catch(() => null);
        if (!resultado || resultado.mensagem !== "Relatório enviado pelo Slack.") {
          throw new Error("Não foi possível confirmar o envio. Confira o canal Slack antes de tentar novamente.");
        }
        feedbackRelatorio.textContent = resultado.mensagem;
        return;
      }
      if (!resposta.headers.get("content-type")?.includes("application/pdf")) {
        throw new Error("Resposta inválida do servidor.");
      }
      const url = URL.createObjectURL(await resposta.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "relatorio-memoria-ram.pdf";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      dialogoRelatorio.close();
    } catch (erro) {
      feedbackRelatorio.textContent = slack && erro instanceof TypeError
        ? "Falha de comunicação. Confira o canal Slack antes de tentar novamente."
        : erro.message;
    } finally {
      relatorioOcupado = false;
      sincronizarControlesRelatorio();
      dialogoRelatorio.removeAttribute("aria-busy");
    }
  }

  function preencherMaquinas(maquinas, maquinaSolicitada, maquinaSelecionadaApi) {
    selectMaquina.replaceChildren();
    maquinas.forEach(maquina => selectMaquina.add(new Option(maquina.hostname, maquina.id)));
    const candidatas = [maquinaSolicitada, maquinaSelecionadaApi, maquinas[0] && maquinas[0].id];
    maquinaId = candidatas.find(id => id != null && maquinas.some(maquina => String(maquina.id) === String(id)));
    maquinaId = maquinaId == null ? "" : String(maquinaId);
    selectMaquina.value = maquinaId;
    atualizarTituloMaquina();
    salvarMaquina(maquinaId);
    return maquinaId;
  }

  async function carregarMaquinas() {
    if (maquinasCarregadas || !empresaId) return;
    maquinasCarregadas = true;
    try {
      const resposta = await fetch(`/monitoramento/dashboard/${encodeURIComponent(empresaId)}`);
      const dados = await resposta.json();
      if (!resposta.ok) throw new Error(dados.mensagem || "Não foi possível carregar a lista de servidores.");
      preencherMaquinas(Array.isArray(dados.maquinas) ? dados.maquinas : [], maquinaId, dados.maquinaSelecionada);
    } catch (erro) {
      console.error("Falha ao carregar servidores da dashboard de memória:", erro);
    }
  }

  function atualizarKpis(metricas, periodoSelecionado, financeiro, analise, regressao) {
    const uso = metricas.usoAtual;
    const processos = metricas.processosAtivos;
    document.querySelector('[data-kpi="usage"]').textContent = uso == null ? "—" : percentual(uso);
    document.querySelector('[data-kpi-bar="usage"]').style.width = `${Math.max(0, Math.min(100, Number(uso) || 0))}%`;
    document.querySelector("#current-processes").textContent = processos == null
      ? "Processos ativos: —"
      : `Processos ativos: ${numero(processos)}`;
    document.querySelector("#current-timestamp").textContent = metricas.dataHoraAtual
      ? `Captura: ${dataHora(metricas.dataHoraAtual)}`
      : "Sem captura disponível";

    document.querySelector('[data-kpi="p95"]').textContent = metricas.p95 == null ? "—" : percentual(metricas.p95);
    document.querySelector('[data-kpi-bar="p95"]').style.width = `${Math.max(0, Math.min(100, Number(metricas.p95) || 0))}%`;
    document.querySelector("#p95-period").textContent = metricas.p95 == null
      ? "Sem dados no período"
      : `Capacidade efetiva desconsiderando picos · ${periodoSelecionado}`;

    document.querySelector('[data-kpi="ram-total"]').textContent = metricas.ramTotalGb == null
      ? "—"
      : `${numero(metricas.ramTotalGb)} GB`;
    document.querySelector("#ram-total-info").textContent = metricas.ramTotalGb == null
      ? "Sem capacidade registrada"
      : "Capacidade registrada no coletor";

    const valorDesperdicio = financeiro && financeiro.desperdicioMensal;
    document.querySelector("#waste-value").textContent = valorDesperdicio == null ? "—" : `${moeda(valorDesperdicio)}/mês`;
    const capacidadeComercial = financeiro && financeiro.capacidadeComercialGb;
    document.querySelector("#waste-description").textContent = [
      financeiro && financeiro.motivoDesperdicio,
      capacidadeComercial == null ? null : `Instância equivalente a ${numero(capacidadeComercial)} GB;`,
      "estimativa proporcional, não é uma cobrança oficial da AWS."
    ].filter(Boolean).join(" ");

    const capacidade = analise && analise.capacidadeOciosa;
    document.querySelector("#idle-percent").textContent = capacidade && capacidade.percentual != null
      ? `${numero(capacidade.percentual)}% de capacidade ociosa`
      : "Indisponível";
    document.querySelector("#idle-gb").textContent = capacidade && capacidade.gb != null
      ? `${numero(capacidade.gb)} GB disponíveis pelo P95`
      : "RAM ociosa indisponível";
    document.querySelector("#idle-description").textContent = capacidade && capacidade.descricao
      ? capacidade.descricao
      : "Sem dados válidos de P95 ou capacidade.";

    const porProcesso = analise && analise.custoPorProcesso;
    const inclinacao = regressao && regressao.a != null
      ? Number(regressao.a)
      : null;
    const intercepto = regressao && regressao.b != null
      ? Number(regressao.b)
      : null;
    const regressaoValida = inclinacao !== null && Number.isFinite(inclinacao)
      && intercepto !== null && Number.isFinite(intercepto);
    const cargaEstavel = regressaoValida && inclinacao <= 0;
    document.querySelector("#process-mb").textContent = cargaEstavel
      ? "Carga estável no período"
      : porProcesso && porProcesso.mb != null
      ? `${numero(porProcesso.mb)} MB estimados por processo`
      : "Consumo por processo indisponível";
    document.querySelector("#process-cost").textContent = cargaEstavel
      ? "Sem custo incremental de RAM"
      : porProcesso && porProcesso.custoMensal != null
      ? `${moeda(porProcesso.custoMensal)}/mês por processo adicional`
      : "Custo mensal por processo indisponível";
    document.querySelector("#process-description").textContent = cargaEstavel
      ? "Regressão linear estável ou sem tendência de alta por processo adicional."
      : porProcesso && porProcesso.descricao
      ? porProcesso.descricao
      : "Não foi possível estimar o consumo por processo.";

    const margem = analise && analise.margemProcessos;
    document.querySelector("#process-margin").textContent = cargaEstavel
      ? "Operação estável"
      : margem && margem.quantidade != null
      ? (Number(margem.quantidade) > 0 ? `+${numero(margem.quantidade)} processos` : "0 processos adicionais")
      : "Margem indisponível";
    document.querySelector("#margin-description").textContent = cargaEstavel
      ? "Sem tendência de alta na regressão para projetar limite de 80%."
      : margem && margem.descricao
      ? margem.descricao
      : "Não foi possível calcular a margem.";

    const recomendacao = analise && analise.recomendacao;
    document.querySelector("#recommendation-title").textContent = recomendacao && recomendacao.titulo
      ? recomendacao.titulo
      : "Dados insuficientes";
    document.querySelector("#recommendation-description").textContent = recomendacao && recomendacao.descricao
      ? recomendacao.descricao
      : "Ainda não há dados suficientes para recomendar um redimensionamento.";
    document.querySelector("#recommendation-capacity").textContent = recomendacao && recomendacao.capacidadeRecomendadaGb != null
      ? `Capacidade comercial sugerida: ${numero(recomendacao.capacidadeRecomendadaGb)} GB.`
      : "";
    document.querySelector("#recommendation-savings").textContent = recomendacao && recomendacao.economiaMensal != null
      ? `Economia mensal estimada: ${moeda(recomendacao.economiaMensal)}.`
      : (recomendacao && recomendacao.classificacao === "superdimensionado" ? "Economia mensal indisponível sem uma configuração menor e segura." : "");
    document.querySelector("#recommendation-note").textContent = financeiro && financeiro.nota
      ? financeiro.nota
      : "A recomendação é uma estimativa e não garante capacidade operacional futura.";
    const recommendationCard = document.querySelector(".memoria-recommendation-card");
    recommendationCard.dataset.state = recomendacao && recomendacao.classificacao || "insuficiente";
  }

  function formatarDuracao(ms) {
    if (!Number.isFinite(Number(ms)) || Number(ms) < 0) return "—";
    const minutos = Math.floor(Number(ms) / 60000);
    const horas = Math.floor(minutos / 60);
    const minutosRestantes = minutos % 60;
    if (horas && minutosRestantes) return `${horas}h ${minutosRestantes}min`;
    if (horas) return `${horas}h`;
    return `${minutos}min`;
  }

  function atualizarDistribuicaoTempo(distribuicao, limiteAlerta, limiteCritico, periodoSelecionado) {
    const feedback = document.querySelector("#capacity-feedback");
    const totalCapacity = document.querySelector("#capacity-total");
    const totalPercent = document.querySelector("#capacity-total-percent");
    const totalDetail = document.querySelector("#capacity-total-detail");
    const faixas = distribuicao && distribuicao.faixas || {};
    const alertaDisponivel = Boolean(distribuicao && distribuicao.limiteAlertaDisponivel);
    const criticoDisponivel = Boolean(distribuicao && distribuicao.limiteCriticoDisponivel);
    const alerta = limiteAlerta != null && Number.isFinite(Number(limiteAlerta)) ? Number(limiteAlerta) : null;
    const critico = limiteCritico != null && Number.isFinite(Number(limiteCritico)) ? Number(limiteCritico) : null;
    document.querySelector("#capacity-alert-label").textContent = alertaDisponivel && alerta != null ? numero(alerta) : "—";
    document.querySelector("#capacity-critical-label").textContent = criticoDisponivel && critico != null ? numero(critico) : "—";
    document.querySelector("#capacity-reserve-start").textContent = criticoDisponivel && critico != null ? numero(critico) : "—";
    totalCapacity.textContent = `Período selecionado · ${periodoSelecionado || "—"}`;

    const rows = [
      { tipo: "usage", faixa: faixas.operacaoNormal, disponivel: alertaDisponivel },
      { tipo: "safety", faixa: faixas.alerta, disponivel: alertaDisponivel },
      { tipo: "reserve", faixa: faixas.critica, disponivel: criticoDisponivel }
    ];
    rows.forEach(({ tipo, faixa, disponivel }) => {
      const percentNode = document.querySelector(`#capacity-${tipo}-percent`);
      const detailNode = document.querySelector(`#capacity-${tipo}-detail`);
      const bar = document.querySelector(`#capacity-${tipo}-bar`);
      const percent = faixa && faixa.percentual != null ? Number(faixa.percentual) : null;
      const captures = faixa && Number.isFinite(Number(faixa.capturas)) ? Number(faixa.capturas) : 0;
      const time = faixa && Number.isFinite(Number(faixa.tempoMs)) ? Number(faixa.tempoMs) : 0;
      if (!disponivel) {
        percentNode.textContent = "—";
        detailNode.textContent = tipo === "reserve" ? "Sem limite crítico configurado" : "Limites não configurados";
        bar.style.width = "0%";
        return;
      }
      percentNode.textContent = percent == null ? "—" : percentual(percent);
      detailNode.textContent = `${formatarDuracao(time)} · ${numero(captures)} capturas`;
      bar.style.width = `${percent == null ? 0 : Math.max(0, Math.min(100, percent))}%`;
    });

    const tempoTotal = distribuicao && Number.isFinite(Number(distribuicao.tempoTotalMonitoradoMs))
      ? Number(distribuicao.tempoTotalMonitoradoMs) : null;
    const capturasTotais = distribuicao && Number.isFinite(Number(distribuicao.capturasValidas))
      ? Number(distribuicao.capturasValidas) : 0;
    totalPercent.textContent = tempoTotal == null ? "—" : formatarDuracao(tempoTotal);
    const maiorEpisodio = distribuicao && Number(distribuicao.maiorEpisodioAcimaAlertaMs) > 0
      ? ` · Maior episódio acima do alerta: ${formatarDuracao(distribuicao.maiorEpisodioAcimaAlertaMs)}` : "";
    totalDetail.textContent = `${numero(capturasTotais)} capturas válidas analisadas${maiorEpisodio}`;
    feedback.textContent = capturasTotais ? "" : "Não há capturas válidas de RAM neste período.";
    feedback.hidden = Boolean(capturasTotais);
  }

  function atualizarCenariosCapacidade(cenarios) {
    const corpo = document.querySelector("#capacity-scenarios");
    const contexto = document.querySelector("#finops-context");
    corpo.replaceChildren();

    if (!cenarios || !Array.isArray(cenarios.linhas) || !cenarios.linhas.length) {
      const linha = document.createElement("tr");
      const celula = document.createElement("td");
      celula.colSpan = 5;
      celula.textContent = "Não foi possível carregar os cenários de capacidade.";
      linha.append(celula);
      corpo.append(linha);
      contexto.textContent = "Os cenários dependem do P95, da capacidade instalada, do limite de alerta e da cotação.";
      return;
    }

    const resumo = [];
    resumo.push(cenarios.consumoEfetivoGb == null
      ? "Consumo efetivo P95 indisponível"
      : `Consumo efetivo P95: ${numero(cenarios.consumoEfetivoGb)} GB`);
    resumo.push(cenarios.limiteAlertaPercentual == null
      ? "limite de alerta indisponível"
      : `limite de alerta: ${numero(cenarios.limiteAlertaPercentual)}%`);
    if (cenarios.pisoIdealPercentual != null && cenarios.inicioAtencaoPercentual != null) {
      resumo.push(`faixa ideal: ${numero(cenarios.pisoIdealPercentual)}% a menos de ${numero(cenarios.inicioAtencaoPercentual)}%`);
    }
    const origemCotacao = cenarios.cotacaoFallback ? "taxa padrão" : "PTAX de venda";
    const dataCotacao = cenarios.dataCotacao ? ` · fechamento ${dataHora(cenarios.dataCotacao)}` : "";
    resumo.push(`${origemCotacao}: ${moeda(cenarios.cotacaoUsdBrl)}/US$${dataCotacao}`);
    if (cenarios.capacidadeRecomendadaGb != null) {
      resumo.push(`plano sugerido na recomendação: ${numero(cenarios.capacidadeRecomendadaGb)} GB`);
    }
    contexto.textContent = resumo.join(" · ");

    const classesStatus = {
      subdimensionado: "memoria-finops-status--subdimensionado",
      risco: "memoria-finops-status--risco",
      atencao: "memoria-finops-status--atencao",
      ideal: "memoria-finops-status--ideal",
      ocioso: "memoria-finops-status--ocioso"
    };

    cenarios.linhas.forEach(cenario => {
      const linha = document.createElement("tr");
      const capacidade = document.createElement("td");
      capacidade.className = "memoria-finops-capacity";
      capacidade.append(document.createTextNode(`${numero(cenario.capacidadeGb)} GB`));
      const badges = document.createElement("span");
      badges.className = "memoria-finops-badges";
      if (cenario.planoAtual) {
        const badgeAtual = document.createElement("span");
        badgeAtual.className = "memoria-finops-badge memoria-finops-badge--current";
        badgeAtual.textContent = "Plano atual";
        badges.append(badgeAtual);
      }
      if (cenario.planoRecomendado) {
        const badgeRecomendado = document.createElement("span");
        badgeRecomendado.className = "memoria-finops-badge memoria-finops-badge--recommended";
        badgeRecomendado.textContent = "Recomendado";
        badges.append(badgeRecomendado);
      }
      capacidade.append(badges);
      linha.append(capacidade);

      const custo = document.createElement("td");
      const valorCusto = document.createElement("span");
      valorCusto.className = "memoria-finops-number";
      valorCusto.textContent = `${moeda(cenario.custoMensal)}/mês`;
      const referenciaUsd = document.createElement("span");
      referenciaUsd.className = "memoria-finops-subtext";
      referenciaUsd.textContent = `US$ ${numero(cenario.custoMensalUsd)}/mês`;
      custo.append(valorCusto, referenciaUsd);
      linha.append(custo);

      const uso = document.createElement("td");
      const valorUso = document.createElement("span");
      valorUso.className = "memoria-finops-number";
      valorUso.textContent = cenario.usoProjetadoPercentual == null
        ? "—"
        : cenario.usoProjetadoPercentual > 100
          ? `${percentualCenario(cenario.usoProjetadoPercentual)}% · acima de 100%`
          : `${percentualCenario(cenario.usoProjetadoPercentual)}%`;
      uso.append(valorUso);
      linha.append(uso);

      const margem = document.createElement("td");
      const valorMargem = document.createElement("span");
      valorMargem.className = "memoria-finops-number";
      if (cenario.margemGb == null || cenario.margemPercentual == null) {
        valorMargem.textContent = "—";
      } else if (cenario.margemGb >= 0) {
        valorMargem.textContent = `${numero(cenario.margemGb)} GB livres`;
        const detalheMargem = document.createElement("span");
        detalheMargem.className = "memoria-finops-subtext";
        detalheMargem.textContent = `${percentualCenario(cenario.margemPercentual)} p.p. até o alerta`;
        margem.append(valorMargem, detalheMargem);
      } else {
        valorMargem.textContent = `Faltam ${numero(Math.abs(cenario.margemGb))} GB`;
        const detalheMargem = document.createElement("span");
        detalheMargem.className = "memoria-finops-subtext";
        detalheMargem.textContent = `${percentualCenario(Math.abs(cenario.margemPercentual))} p.p. acima do alerta`;
        margem.append(valorMargem, detalheMargem);
      }
      if (!margem.contains(valorMargem)) margem.append(valorMargem);
      linha.append(margem);

      const statusImpacto = document.createElement("td");
      const status = document.createElement("span");
      status.className = "memoria-finops-status";
      const classeStatus = classesStatus[cenario.status];
      if (classeStatus) status.classList.add(classeStatus);
      status.textContent = cenario.statusLabel || "Dados indisponíveis";
      statusImpacto.append(status);

      const impacto = document.createElement("span");
      impacto.className = "memoria-finops-impact";
      if (cenario.planoAtual) {
        impacto.textContent = "Plano atual";
      } else if (cenario.diferencaMensal == null) {
        impacto.textContent = "Comparativo financeiro indisponível";
      } else if (cenario.diferencaMensal > 0) {
        const contextoImpacto = cenario.planoRecomendado && cenarios.usoProjetadoAtualPercentual >= cenarios.limiteAlertaPercentual
          ? "para ficar abaixo do alerta"
          : "vs. plano atual";
        impacto.classList.add("memoria-finops-impact--increase");
        impacto.textContent = `+ ${moeda(cenario.diferencaMensal)}/mês ${contextoImpacto}`;
      } else if (cenario.diferencaMensal < 0) {
        const semRisco = cenario.status === "ideal" || cenario.status === "ocioso";
        impacto.classList.add(semRisco ? "memoria-finops-impact--saving" : "memoria-finops-impact--increase");
        impacto.textContent = semRisco
          ? `− ${moeda(Math.abs(cenario.diferencaMensal))}/mês de economia`
          : cenario.status === "atencao"
            ? `− ${moeda(Math.abs(cenario.diferencaMensal))}/mês vs. atual · margem apertada`
            : `− ${moeda(Math.abs(cenario.diferencaMensal))}/mês vs. atual · não atende ao alerta`;
      } else {
        impacto.textContent = "Mesmo custo mensal do plano atual";
      }
      statusImpacto.append(impacto);
      linha.append(statusImpacto);
      corpo.append(linha);
    });
  }

  function formatarRegressao(regressao) {
    if (regressao.a == null || regressao.b == null) {
      return "Regressão indisponível: são necessários ao menos dois pontos e variação em X.";
    }
    const r2 = regressao.r2 == null ? "não definido" : numero(regressao.r2);
    return `Y = ${numero(regressao.a)}X ${regressao.b < 0 ? "−" : "+"} ${numero(Math.abs(regressao.b))} · R² = ${r2}`;
  }


  function montarGrafico(pontos, regressao, limiteAlerta, limiteCritico) {
    if (grafico) {
      grafico.destroy();
      grafico = null;
    }

    const observacoes = pontos.map(ponto => ({
      dataHora: ponto.data_hora,
      timestamp: new Date(ponto.data_hora).getTime(),
      processos: Number(ponto.processos_ativos),
      ram: Number(ponto.uso_memoria)
    })).filter(ponto => Number.isFinite(ponto.processos) && Number.isFinite(ponto.ram));
    const labels = observacoes.map(ponto => dataEixo(ponto.dataHora));
    const alertaValido = limiteAlerta != null && Number.isFinite(Number(limiteAlerta));
    const criticoValido = limiteCritico != null && Number.isFinite(Number(limiteCritico));
    const maximoProcessos = observacoes.reduce((maximo, ponto) => Math.max(maximo, ponto.processos), 0);
    const datasets = [{
      label: "Uso de RAM",
      data: observacoes.map(ponto => ponto.ram),
      yAxisID: "yRam",
      borderColor: cores.pontos,
      backgroundColor: ({ chart }) => {
        const { ctx, chartArea } = chart;
        if (!chartArea) return "rgba(91,141,239,.12)";
        const gradiente = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
        gradiente.addColorStop(0, "rgba(91,141,239,.18)");
        gradiente.addColorStop(1, "rgba(91,141,239,.01)");
        return gradiente;
      },
      segment: {
        borderColor: contexto => {
          const maiorUsoDoTrecho = Math.max(observacoes[contexto.p0DataIndex].ram, observacoes[contexto.p1DataIndex].ram);
          if (criticoValido && maiorUsoDoTrecho >= Number(limiteCritico)) return cores.critico;
          if (alertaValido && maiorUsoDoTrecho >= Number(limiteAlerta)) return cores.atencao;
          return cores.pontos;
        }
      },
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      pointHitRadius: 8,
      tension: 0.2,
      fill: true
    }, {
      label: "Processos ativos",
      data: observacoes.map(ponto => ponto.processos),
      yAxisID: "yProcessos",
      borderColor: cores.processos,
      backgroundColor: cores.processos,
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      pointHitRadius: 8,
      tension: 0.2,
      fill: false
    }];

    if (alertaValido) {
      datasets.push({
        label: "Limite de atenção",
        data: observacoes.map(() => Number(limiteAlerta)),
        yAxisID: "yRam",
        borderColor: cores.atencao,
        backgroundColor: cores.atencao,
        borderWidth: 1.5,
        borderDash: [6, 5],
        pointRadius: 0,
        pointHoverRadius: 0,
        pointHitRadius: 0,
        tension: 0,
        fill: false
      });
    }

    if (criticoValido) {
      datasets.push({
        label: "Limite crítico",
        data: observacoes.map(() => Number(limiteCritico)),
        yAxisID: "yRam",
        borderColor: cores.critico,
        backgroundColor: cores.critico,
        borderWidth: 1.5,
        borderDash: [6, 5],
        pointRadius: 0,
        pointHoverRadius: 0,
        pointHitRadius: 0,
        tension: 0,
        fill: false
      });
    }

    grafico = new Chart(canvas, {
      type: "line",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            mode: "index",
            intersect: false,
            callbacks: {
              title: itens => {
                const ponto = observacoes[itens[0] && itens[0].dataIndex];
                return ponto ? dataHora(ponto.dataHora) : "";
              },
              label: item => item.dataset.label === "Uso de RAM"
                ? `Uso de RAM: ${percentual(item.parsed.y)}`
                : item.dataset.label === "Processos ativos"
                  ? `Processos ativos: ${numero(item.parsed.y)}`
                  : `${item.dataset.label}: ${percentual(item.parsed.y)}`
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            afterBuildTicks: axis => {
              if (periodo === "7d" || !observacoes.length) return;
              const vistos = new Set();
              const ticksCincoMinutos = [];
              observacoes.forEach((ponto, indice) => {
                if (!Number.isFinite(ponto.timestamp)) return;
                const data = new Date(ponto.timestamp);
                const minuto = data.getMinutes();
                if (minuto % 5 !== 0) return;
                const chave = `${data.getHours()}:${minuto}`;
                if (vistos.has(chave)) return;
                vistos.add(chave);
                ticksCincoMinutos.push({ value: indice });
              });
              if (ticksCincoMinutos.length >= 2) {
                axis.ticks = ticksCincoMinutos;
              }
            },
            ticks: { color: "rgba(184,194,204,.65)", autoSkip: true, autoSkipPadding: 14, maxTicksLimit: 8, maxRotation: 0 }
          },
          yRam: {
            type: "linear",
            position: "left",
            min: 0,
            max: 100,
            title: { display: true, text: "Uso de memória RAM (%)", color: "rgba(184,194,204,.9)" },
            grid: { color: "rgba(184,194,204,.07)" },
            ticks: { color: "rgba(184,194,204,.7)", callback: valor => `${valor}%` }
          },
          yProcessos: {
            type: "linear",
            position: "right",
            beginAtZero: true,
            max: maximoProcessos + Math.max(maximoProcessos * 0.2, 1),
            title: { display: true, text: "Processos ativos", color: cores.processos },
            grid: { drawOnChartArea: false },
            ticks: { color: cores.processos, precision: 0 }
          }
        }
      }
    });

    feedbackGrafico.textContent = observacoes.length
      ? `${observacoes.length} capturas no período${alertaValido || criticoValido ? "" : " · sem limites configurados"}`
      : "Sem capturas pareadas no período selecionado.";
    feedbackRegressao.textContent = formatarRegressao(regressao || { a: null, b: null, r2: null });
  }


  // function montarGrafico(pontos, regressao, limiteAlerta, limiteCritico) {
  //   if (grafico) {
  //     grafico.destroy();
  //     grafico = null;
  //   }

  //   const observacoes = pontos.map(ponto => ({
  //     dataHora: ponto.data_hora,
  //     timestamp: new Date(ponto.data_hora).getTime(),
  //     processos: Number(ponto.processos_ativos),
  //     ram: Number(ponto.uso_memoria)
  //   })).filter(ponto => Number.isFinite(ponto.timestamp) && Number.isFinite(ponto.processos) && Number.isFinite(ponto.ram))
  //     .sort((a, b) => a.timestamp - b.timestamp);
  //   const primeiroTimestamp = observacoes[0]?.timestamp;
  //   const ultimoTimestamp = observacoes.at(-1)?.timestamp;
  //   const passoCincoMinutos = 5 * 60 * 1000;
  //   const inicioEixo = primeiroTimestamp == null ? undefined : Math.floor(primeiroTimestamp / passoCincoMinutos) * passoCincoMinutos;
  //   const fimEixo = ultimoTimestamp == null ? undefined : Math.ceil(ultimoTimestamp / passoCincoMinutos) * passoCincoMinutos;
  //   const alertaValido = limiteAlerta != null && Number.isFinite(Number(limiteAlerta));
  //   const criticoValido = limiteCritico != null && Number.isFinite(Number(limiteCritico));
  //   const maximoProcessos = observacoes.reduce((maximo, ponto) => Math.max(maximo, ponto.processos), 0);
  //   const datasets = [{
  //     label: "Uso de RAM",
  //     data: observacoes.map(ponto => ({ x: ponto.timestamp, y: ponto.ram })),
  //     yAxisID: "yRam",
  //     borderColor: cores.pontos,
  //     backgroundColor: ({ chart }) => {
  //       const { ctx, chartArea } = chart;
  //       if (!chartArea) return "rgba(91,141,239,.12)";
  //       const gradiente = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
  //       gradiente.addColorStop(0, "rgba(91,141,239,.18)");
  //       gradiente.addColorStop(1, "rgba(91,141,239,.01)");
  //       return gradiente;
  //     },
  //     segment: {
  //       borderColor: contexto => {
  //         const maiorUsoDoTrecho = Math.max(observacoes[contexto.p0DataIndex].ram, observacoes[contexto.p1DataIndex].ram);
  //         if (criticoValido && maiorUsoDoTrecho >= Number(limiteCritico)) return cores.critico;
  //         if (alertaValido && maiorUsoDoTrecho >= Number(limiteAlerta)) return cores.atencao;
  //         return cores.pontos;
  //       }
  //     },
  //     borderWidth: 2,
  //     pointRadius: 0,
  //     pointHoverRadius: 4,
  //     pointHitRadius: 8,
  //     tension: 0.2,
  //     fill: true
  //   }, {
  //     label: "Processos ativos",
  //     data: observacoes.map(ponto => ({ x: ponto.timestamp, y: ponto.processos })),
  //     yAxisID: "yProcessos",
  //     borderColor: cores.processos,
  //     backgroundColor: cores.processos,
  //     borderWidth: 2,
  //     pointRadius: 0,
  //     pointHoverRadius: 4,
  //     pointHitRadius: 8,
  //     tension: 0.2,
  //     fill: false
  //   }];

  //   if (alertaValido) {
  //     datasets.push({
  //       label: "Limite de atenção",
  //       data: observacoes.map(ponto => ({ x: ponto.timestamp, y: Number(limiteAlerta) })),
  //       yAxisID: "yRam",
  //       borderColor: cores.atencao,
  //       backgroundColor: cores.atencao,
  //       borderWidth: 1.5,
  //       borderDash: [6, 5],
  //       pointRadius: 0,
  //       pointHoverRadius: 0,
  //       pointHitRadius: 0,
  //       tension: 0,
  //       fill: false
  //     });
  //   }

  //   if (criticoValido) {
  //     datasets.push({
  //       label: "Limite crítico",
  //       data: observacoes.map(ponto => ({ x: ponto.timestamp, y: Number(limiteCritico) })),
  //       yAxisID: "yRam",
  //       borderColor: cores.critico,
  //       backgroundColor: cores.critico,
  //       borderWidth: 1.5,
  //       borderDash: [6, 5],
  //       pointRadius: 0,
  //       pointHoverRadius: 0,
  //       pointHitRadius: 0,
  //       tension: 0,
  //       fill: false
  //     });
  //   }

  //   grafico = new Chart(canvas, {
  //     type: "line",
  //     data: { datasets },
  //     options: {
  //       responsive: true,
  //       maintainAspectRatio: false,
  //       interaction: { mode: "index", intersect: false },
  //       plugins: {
  //         legend: { display: false },
  //         tooltip: {
  //           mode: "index",
  //           intersect: false,
  //           callbacks: {
  //             title: itens => {
  //               const ponto = observacoes[itens[0] && itens[0].dataIndex];
  //               return ponto ? dataHora(ponto.dataHora) : "";
  //             },
  //             label: item => item.dataset.label === "Uso de RAM"
  //               ? `Uso de RAM: ${percentual(item.parsed.y)}`
  //               : item.dataset.label === "Processos ativos"
  //                 ? `Processos ativos: ${numero(item.parsed.y)}`
  //                 : `${item.dataset.label}: ${percentual(item.parsed.y)}`
  //           }
  //         }
  //       },
  //       scales: {
  //         x: {
  //           type: "linear",
  //           min: inicioEixo,
  //           max: fimEixo,
  //           grid: { display: false },
  //           ticks: {
  //             color: "rgba(184,194,204,.65)",
  //             stepSize: periodo === "7d" ? undefined : passoCincoMinutos,
  //             autoSkip: true,
  //             autoSkipPadding: 12,
  //             includeBounds: true,
  //             maxTicksLimit: 7,
  //             maxRotation: 0,
  //             callback: valor => dataEixo(valor)
  //           }
  //         },
  //         yRam: {
  //           type: "linear",
  //           position: "left",
  //           min: 0,
  //           max: 100,
  //           title: { display: true, text: "Uso de memória RAM (%)", color: "rgba(184,194,204,.9)" },
  //           grid: { color: "rgba(184,194,204,.07)" },
  //           ticks: { color: "rgba(184,194,204,.7)", callback: valor => `${valor}%` }
  //         },
  //         yProcessos: {
  //           type: "linear",
  //           position: "right",
  //           beginAtZero: true,
  //           max: maximoProcessos + Math.max(maximoProcessos * 0.2, 1),
  //           title: { display: true, text: "Processos ativos", color: cores.processos },
  //           grid: { drawOnChartArea: false },
  //           ticks: { color: cores.processos, precision: 0 }
  //         }
  //       }
  //     }
  //   });

  //   feedbackGrafico.textContent = observacoes.length
  //     ? `${observacoes.length} capturas no período${alertaValido || criticoValido ? "" : " · sem limites configurados"}`
  //     : "Sem capturas pareadas no período selecionado.";
  //   feedbackRegressao.textContent = formatarRegressao(regressao || { a: null, b: null, r2: null });
  // }

  function selecionarProximaMaquina() {
    const proximaOpcao = Array.from(selectMaquina.options).find(opcao => opcao.value && opcao.value !== String(maquinaId));
    maquinaId = proximaOpcao ? String(proximaOpcao.value) : "";
    if (proximaOpcao) selectMaquina.value = maquinaId;
    versaoCaptura = null;
    versaoConfiguracao = null;
    salvarMaquina(maquinaId);
    revisaoSelecao += 1;
    snapshotRelatorio = null;
    atualizarDisponibilidadeRelatorio();
    atualizarTituloMaquina();
    carregamentoPendente = true;
    forcarProximoCarregamento = true;
  }

  async function carregar(forcarCompleto = false) {
    if (!empresaId) {
      mostrarErro("Faça login para consultar a análise de memória.");
      return;
    }

    if (carregando) {
      carregamentoPendente = true;
      if (forcarCompleto) forcarProximoCarregamento = true;
      return;
    }

    carregando = true;
    await carregarMaquinas();
    const maquinaSolicitada = String(maquinaId || "");
    const periodoSolicitado = periodo;
    const revisaoSolicitada = revisaoSelecao;
    feedbackPagina.hidden = true;
    if (!dadosCarregados) feedbackGrafico.textContent = "Carregando capturas...";

    try {
      const parametros = new URLSearchParams({ periodo: periodoSolicitado });
      if (maquinaSolicitada) parametros.set("maquinaId", maquinaSolicitada);
      if (!forcarCompleto && dadosCarregados && maquinaSolicitada && versaoCaptura != null) {
        parametros.set("versao", String(versaoCaptura));
        if (versaoConfiguracao != null) parametros.set("versaoConfiguracao", String(versaoConfiguracao));
      }
      const resposta = await fetch(`/memoria/eficiencia/${encodeURIComponent(empresaId)}?${parametros}`);
      const dados = await resposta.json();
      if (revisaoSolicitada !== revisaoSelecao
        || String(maquinaId || "") !== maquinaSolicitada
        || periodo !== periodoSolicitado) {
        carregamentoPendente = true;
        return;
      }

      if (dados.maquinaIndisponivel || (resposta.status === 404 && maquinaSolicitada)) {
        selecionarProximaMaquina();
        return;
      }
      if (!resposta.ok) throw new Error(dados.mensagem || "Não foi possível carregar a análise de memória.");

      if (dados.semAlteracao) {
        versaoCaptura = dados.versaoCaptura;
        versaoConfiguracao = dados.versaoConfiguracao == null ? versaoConfiguracao : String(dados.versaoConfiguracao);
        feedbackPagina.hidden = true;
        atualizarDisponibilidadeRelatorio();
        return;
      }

      const maquinas = Array.isArray(dados.maquinas) ? dados.maquinas : [];
      const maquinaSelecionada = preencherMaquinas(maquinas, maquinaSolicitada, dados.maquinaSelecionada);
      if (maquinaSolicitada && maquinaSelecionada !== maquinaSolicitada) {
        versaoCaptura = null;
        versaoConfiguracao = null;
        carregamentoPendente = true;
        forcarProximoCarregamento = true;
        return;
      }

      atualizarKpis(dados.metricas || {}, dados.periodo && dados.periodo.chave || periodo, dados.financeiro || {}, dados.analise || {}, dados.regressao || null);
      atualizarDistribuicaoTempo(
        dados.distribuicaoTempo,
        dados.limiteAlerta,
        dados.limiteCritico,
        dados.periodo && dados.periodo.chave || periodo
      );
      atualizarCenariosCapacidade(dados.financeiro && dados.financeiro.cenariosCapacidade);
      montarGrafico(dados.pontos || [], dados.regressao, dados.limiteAlerta, dados.limiteCritico);
      versaoCaptura = dados.versaoCaptura == null ? null : dados.versaoCaptura;
      versaoConfiguracao = dados.versaoConfiguracao == null ? null : String(dados.versaoConfiguracao);
      dadosCarregados = true;
      const referencia = dados.periodo && dados.periodo.fim;
      snapshotRelatorio = maquinaSelecionada && referencia && Number.isFinite(new Date(referencia).getTime())
        ? {
            maquinaId: String(maquinaSelecionada),
            periodo: periodoSolicitado,
            referencia: new Date(referencia).toISOString(),
            hostname: selectMaquina.selectedOptions[0]?.textContent || "Máquina selecionada"
          }
        : null;
      atualizarDisponibilidadeRelatorio();
      feedbackPagina.hidden = true;
    } catch (erro) {
      if (revisaoSolicitada !== revisaoSelecao) {
        carregamentoPendente = true;
        return;
      }
      mostrarErro(erro.message);
      feedbackGrafico.textContent = "Não foi possível carregar os dados do gráfico.";
      feedbackRegressao.textContent = "";
    } finally {
      carregando = false;
      if (carregamentoPendente) {
        const forcar = forcarProximoCarregamento;
        carregamentoPendente = false;
        forcarProximoCarregamento = false;
        carregar(forcar);
      }
    }
  }

  selectMaquina.addEventListener("change", () => {
    maquinaId = selectMaquina.value;
    snapshotRelatorio = null;
    atualizarDisponibilidadeRelatorio();
    revisaoSelecao += 1;
    versaoCaptura = null;
    versaoConfiguracao = null;
    atualizarTituloMaquina();
    salvarMaquina(maquinaId);
    carregar(true);
  });

  document.querySelectorAll("[data-period]").forEach(botao => botao.addEventListener("click", () => {
    periodo = botao.dataset.period;
    snapshotRelatorio = null;
    atualizarDisponibilidadeRelatorio();
    revisaoSelecao += 1;
    versaoCaptura = null;
    versaoConfiguracao = null;
    document.querySelectorAll("[data-period]").forEach(item => {
      const ativo = item === botao;
      item.classList.toggle("is-active", ativo);
      item.setAttribute("aria-pressed", String(ativo));
    });
    carregar(true);
  }));

  document.querySelectorAll("[data-user-name]").forEach(elemento => {
    elemento.textContent = sessionStorage.NOME_USUARIO || "Usuário";
  });

  botaoExportar.addEventListener("click", abrirDialogoRelatorio);
  botaoAbrirProjecao.addEventListener("click", () => dialogoProjecao.showModal());
  botaoFecharProjecao.addEventListener("click", () => dialogoProjecao.close());
  botaoGerarRelatorio.addEventListener("click", gerarRelatorio);
  botoesFecharRelatorio.forEach(botao => botao.addEventListener("click", () => {
    if (!relatorioOcupado) dialogoRelatorio.close();
  }));
  dialogoRelatorio.addEventListener("cancel", evento => {
    if (relatorioOcupado) evento.preventDefault();
  });
  destinosRelatorio.forEach(destino => destino.addEventListener("change", sincronizarControlesRelatorio));
  atualizarDisponibilidadeRelatorio();

  carregar(true);
  window.setInterval(() => carregar(), 15000);
})();
