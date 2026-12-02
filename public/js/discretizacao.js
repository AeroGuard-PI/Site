(() => {
  "use strict";

  const empresaId = sessionStorage.EMPRESA_ID;
  const modal = document.querySelector("#limites-dialog");
  const titulo = document.querySelector("#discretizacao-title");
  const subtitulo = document.querySelector("#discretizacao-subtitle");
  const conteudo = document.querySelector("#discretizacao-content");
  const feedback = document.querySelector("[data-discretizacao-feedback]");
  const resetDialog = document.querySelector("#discretizacao-reset-dialog");
  const btnFechar = document.querySelector("#close-limites-dialog");

  if (!modal || !conteudo || !feedback) {
    return;
  }

  let maquinaAtualId = null;

  function mensagem(texto, erro = false) {
    feedback.textContent = texto;
    feedback.classList.toggle("is-visible", Boolean(texto));
    if (erro) {
      feedback.dataset.state = "error";
    } else {
      feedback.dataset.state = "success";
    }
  }

  function criar(tag, texto, classe) {
    const node = document.createElement(tag);
    if (texto !== undefined) {
      node.textContent = texto;
    }
    if (classe) {
      node.className = classe;
    }
    return node;
  }

  function confirmarReset(nomeComponente) {
    return new Promise((resolve) => {
      const descricao = resetDialog.querySelector("#discretizacao-reset-description");
      const confirmar = resetDialog.querySelector("[data-confirm-reset]");
      const cancelar = resetDialog.querySelector("[data-cancel-reset]");
      descricao.textContent = `Os limites de ${nomeComponente} voltarão para ALERTA 80% e CRÍTICO 90%.`;

      function encerrar(resultado) {
        if (resetDialog.open) {
          resetDialog.close();
        }
        confirmar.removeEventListener("click", sim);
        cancelar.removeEventListener("click", nao);
        resetDialog.removeEventListener("cancel", escape);
        resolve(resultado);
      }

      function sim() {
        encerrar(true);
      }

      function nao() {
        encerrar(false);
      }

      function escape(event) {
        event.preventDefault();
        nao();
      }

      confirmar.addEventListener("click", sim);
      cancelar.addEventListener("click", nao);
      resetDialog.addEventListener("cancel", escape);
      resetDialog.showModal();
    });
  }

  async function requisicao(url, options) {
    const resposta = await fetch(url, options);
    if (resposta.status === 204) {
      return null;
    }
    const corpo = await resposta.text();
    let dados = null;
    if (corpo) {
      try {
        dados = JSON.parse(corpo);
      } catch {
        throw new Error(`A API respondeu HTTP ${resposta.status} em um formato inesperado.`);
      }
    }
    if (!resposta.ok) {
      let msgErro = "Não foi possível concluir a operação.";
      if (dados && dados.mensagem) {
        msgErro = dados.mensagem;
      }
      throw new Error(msgErro);
    }
    return dados;
  }

  function renderizarComponente(componente) {
    const article = criar("article", undefined, "discretizacao-item");
    const head = criar("div", undefined, "discretizacao-item__head");
    head.append(criar("h3", componente.componente, "discretizacao-item__title"));

    let textoResumo = "Padrão 80% / 90%";
    if (componente.configurado) {
      textoResumo = `Alerta ${componente.limiteAlerta}% · Crítico ${componente.limiteCritico}%`;
    }
    head.append(criar("span", textoResumo, "discretizacao-range"));
    article.append(head);

    const form = criar("form", undefined, "discretizacao-form");

    const labelAlerta = criar("label", "Alerta (%)");
    const inputAlerta = criar("input");
    inputAlerta.type = "number";
    inputAlerta.min = "0";
    inputAlerta.max = "99";
    inputAlerta.step = "1";
    inputAlerta.required = true;
    if (componente.configurado) {
      inputAlerta.value = String(componente.limiteAlerta);
    } else {
      inputAlerta.value = "80";
    }
    labelAlerta.append(inputAlerta);

    const labelCritico = criar("label", "Crítico (%)");
    const inputCritico = criar("input");
    inputCritico.type = "number";
    inputCritico.min = "1";
    inputCritico.max = "100";
    inputCritico.step = "1";
    inputCritico.required = true;
    if (componente.configurado) {
      inputCritico.value = String(componente.limiteCritico);
    } else {
      inputCritico.value = "90";
    }
    labelCritico.append(inputCritico);

    const actions = criar("div", undefined, "discretizacao-actions");
    const save = criar("button", "Salvar", "btn btn--filled");
    save.type = "submit";
    actions.append(save);

    const reset = criar("button", "Restaurar padrão", "btn btn--secondary");
    reset.type = "button";
    reset.addEventListener("click", async () => {
      const confirmado = await confirmarReset(componente.componente);
      if (!confirmado) {
        return;
      }
      reset.disabled = true;
      try {
        await requisicao(`/discretizacao/${componente.configMaquinaId}/reset`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ empresaId: Number(empresaId) }),
        });
        mensagem(`Limites de ${componente.componente} restaurados para 80% e 90%.`);
        await carregarComponentes();
      } catch (erro) {
        mensagem(erro.message, true);
        reset.disabled = false;
      }
    });
    actions.append(reset);

    form.append(labelAlerta, labelCritico, actions);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const alerta = Number(inputAlerta.value);
      const critico = Number(inputCritico.value);
      if (!Number.isInteger(alerta) || !Number.isInteger(critico) || alerta < 0 || critico > 100 || alerta >= critico) {
        mensagem("Informe limites inteiros entre 0 e 100, com alerta menor que crítico.", true);
        return;
      }
      save.disabled = true;
      try {
        await requisicao(`/discretizacao/${componente.configMaquinaId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            empresaId: Number(empresaId),
            limiteAlerta: alerta,
            limiteCritico: critico,
          }),
        });
        mensagem(`Limites de ${componente.componente} salvos.`);
        await carregarComponentes();
      } catch (erro) {
        mensagem(erro.message, true);
        save.disabled = false;
      }
    });

    article.append(form);
    return article;
  }

  async function carregarComponentes() {
    if (!maquinaAtualId || !empresaId) {
      return;
    }
    conteudo.textContent = "Carregando componentes...";
    try {
      const dados = await requisicao(`/discretizacao/maquina/${encodeURIComponent(maquinaAtualId)}/${encodeURIComponent(empresaId)}`);
      conteudo.replaceChildren();
      if (!dados.length) {
        conteudo.textContent = "Esta máquina não possui componentes ativos.";
        return;
      }
      dados.forEach((item) => conteudo.append(renderizarComponente(item)));
    } catch (erro) {
      conteudo.textContent = "Não foi possível consultar os componentes desta máquina.";
      mensagem(erro.message, true);
    }
  }

  if (btnFechar) {
    btnFechar.addEventListener("click", () => {
      if (modal.open) {
        modal.close();
      }
    });
  }

  window.addEventListener("maquinas:selecionar-limites", (event) => {
    const detalhe = event.detail;
    if (!detalhe || !detalhe.id) {
      return;
    }
    maquinaAtualId = detalhe.id;
    titulo.textContent = `Limites — ${detalhe.hostname}`;
    subtitulo.textContent = "Ajuste os percentuais de alerta e crítico lidos pelos coletores.";
    mensagem("");
    if (!modal.open) {
      modal.showModal();
    }
    carregarComponentes();
  });
})();
