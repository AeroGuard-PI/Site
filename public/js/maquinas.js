(() => {
  "use strict";

  const empresaId = sessionStorage.EMPRESA_ID;
  const form = document.querySelector("#machine-form");
  const machineDialog = document.querySelector("#machine-dialog");
  const formTitle = document.querySelector("#machine-form-title");
  const feedback = document.querySelector("[data-feedback]");
  const formFeedback = document.querySelector("[data-form-feedback]");
  const lista = document.querySelector("#machine-list");
  const busca = document.querySelector("#machine-search");
  const paginacao = document.querySelector("#machine-pagination");
  const pageInfo = document.querySelector("#machine-page-info");
  const btnPrev = document.querySelector("#page-prev");
  const btnNext = document.querySelector("#page-next");
  const formSlack = document.querySelector("#slack-form");
  const feedbackSlack = document.querySelector("[data-slack-feedback]");

  const ITENS_POR_PAGINA = 5;
  let todasMaquinas = [];
  let paginaAtual = 1;

  function mostrar(msg, erro = false, alvo = feedback) {
    alvo.textContent = msg;
    if (erro) {
      alvo.style.color = "#f87171";
    } else {
      alvo.style.color = "#4ade80";
    }
  }

  function notificarAtualizacao() {
    window.dispatchEvent(new CustomEvent("maquinas:atualizadas"));
  }

  async function carregarSlack() {
    const resposta = await fetch(`/empresas/slack/${empresaId}`);
    const dados = await resposta.json();
    if (!resposta.ok) {
      mostrar(dados.mensagem || "Erro ao carregar Slack.", true, feedbackSlack);
      return;
    }

    formSlack.ativo.checked = dados.ativo == 1;
    formSlack.canal.value = dados.canal || "#alertas-criticos";
    formSlack.canal_relatorios.value = dados.canal_relatorios || "";
    formSlack.modo.value = dados.modo;
    formSlack.nivel_minimo.value = dados.nivel_minimo;
    formSlack.cooldown_min.value = dados.cooldown_min;

    const modoTudo = formSlack.modo.value == "TUDO";
    formSlack.nivel_minimo.disabled = modoTudo;
    formSlack.cooldown_min.disabled = modoTudo;
  }

  formSlack.modo.onchange = () => {
    const modoTudo = formSlack.modo.value == "TUDO";
    formSlack.nivel_minimo.disabled = modoTudo;
    formSlack.cooldown_min.disabled = modoTudo;
  };

  formSlack.onsubmit = async (e) => {
    e.preventDefault();
    const resposta = await fetch(`/empresas/slack/${empresaId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ativo: formSlack.ativo.checked,
        canal: formSlack.canal.value,
        canal_relatorios: formSlack.canal_relatorios.value,
        modo: formSlack.modo.value,
        nivel_minimo: formSlack.nivel_minimo.value,
        cooldown_min: Number(formSlack.cooldown_min.value),
      }),
    });
    const dados = await resposta.json();
    if (resposta.ok) {
      mostrar("Preferências do Slack salvas.", false, feedbackSlack);
    } else {
      mostrar(dados.mensagem || "Erro ao salvar.", true, feedbackSlack);
    }
  };

  function abrir(maquina) {
    form.reset();
    mostrar("", false, formFeedback);

    if (maquina) {
      formTitle.textContent = "Editar máquina";
      form.id.value = maquina.id;
      form.hostname.value = maquina.hostname;
      form.so.value = maquina.so;
      form.macAddress.value = maquina.macAddress;
      maquina.componentesIds.forEach((id) => {
        const el = form.querySelector(`[value="${id}"]`);
        if (el) {
          el.checked = true;
        }
      });
    } else {
      formTitle.textContent = "Nova máquina";
      form.id.value = "";
    }

    if (!machineDialog.open) {
      machineDialog.showModal();
    }
  }

  function fecharFormulario() {
    if (machineDialog.open) {
      machineDialog.close();
    }
    form.reset();
  }

  async function componentes() {
    const r = await fetch("/maquinas/componentes");
    const dados = await r.json();
    const area = document.querySelector("#component-options");
    area.replaceChildren();
    dados.forEach((c) => {
      const l = document.createElement("label");
      l.innerHTML = `<input type="checkbox" value="${c.id}"> ${c.nome}`;
      area.append(l);
    });
  }

  function filtrarMaquinas() {
    const termo = busca.value.trim().toLowerCase();
    if (!termo) {
      return todasMaquinas;
    }
    const filtradas = [];
    for (let i = 0; i < todasMaquinas.length; i++) {
      const m = todasMaquinas[i];
      const texto = `${m.hostname} ${m.macAddress}`.toLowerCase();
      if (texto.includes(termo)) {
        filtradas.push(m);
      }
    }
    return filtradas;
  }

  function renderizarLista() {
    const filtradas = filtrarMaquinas();
    const total = filtradas.length;
    let totalPaginas = Math.ceil(total / ITENS_POR_PAGINA);
    if (totalPaginas < 1) {
      totalPaginas = 1;
    }
    if (paginaAtual > totalPaginas) {
      paginaAtual = totalPaginas;
    }

    lista.replaceChildren();

    if (total === 0) {
      if (todasMaquinas.length === 0) {
        lista.innerHTML = '<tr><td colspan="6">Nenhuma máquina cadastrada.</td></tr>';
      } else {
        lista.innerHTML = '<tr><td colspan="6">Nenhuma máquina encontrada para este filtro.</td></tr>';
      }
      pageInfo.textContent = "Página 1 de 1";
      btnPrev.disabled = true;
      btnNext.disabled = true;
      paginacao.hidden = todasMaquinas.length === 0;
      return;
    }

    paginacao.hidden = false;
    const inicio = (paginaAtual - 1) * ITENS_POR_PAGINA;
    let fim = inicio + ITENS_POR_PAGINA;
    if (fim > total) {
      fim = total;
    }

    let sufixo = "máquinas";
    if (total === 1) {
      sufixo = "máquina";
    }
    pageInfo.textContent = `Página ${paginaAtual} de ${totalPaginas} (${total} ${sufixo})`;
    btnPrev.disabled = paginaAtual <= 1;
    btnNext.disabled = paginaAtual >= totalPaginas;

    for (let i = inicio; i < fim; i++) {
      const m = filtradas[i];
      const tr = document.createElement("tr");
      tr.innerHTML = `<td></td><td></td><td></td><td></td><td></td><td><div class="machine-actions-cell"><button class="btn btn--discretizacao" type="button">Discretização</button><button class="btn btn--secondary" type="button">Editar</button><button class="btn btn--danger" type="button">Excluir</button></div></td>`;
      const td = tr.querySelectorAll("td");

      let statusTexto = "Inativa";
      let statusClasse = "status-badge status-badge--off";
      if (Number(m.disponibilidade) === 1) {
        if (Number(m.temCaptura) === 1) {
          statusTexto = "Disponível";
          statusClasse = "status-badge status-badge--ok";
        } else {
          statusTexto = "Pendente";
          statusClasse = "status-badge status-badge--warn";
        }
      }

      const valores = [
        m.hostname,
        m.macAddress,
        m.so,
        m.componentes || "—",
      ];
      for (let j = 0; j < valores.length; j++) {
        td[j].textContent = valores[j];
      }

      const badge = document.createElement("span");
      badge.textContent = statusTexto;
      badge.className = statusClasse;
      td[4].append(badge);

      const [limitesBtn, editar, excluir] = tr.querySelectorAll("button");

      limitesBtn.onclick = () => {
        window.dispatchEvent(
          new CustomEvent("maquinas:selecionar-limites", {
            detail: { id: m.id, hostname: m.hostname },
          }),
        );
      };

      editar.onclick = async () => {
        const res = await fetch(`/maquinas/buscar/${m.id}/${empresaId}`);
        const d = await res.json();
        if (!res.ok) {
          return mostrar(d.mensagem, true);
        }
        const ativos = [];
        for (let k = 0; k < d.length; k++) {
          if (d[k].componenteId && Number(d[k].disponibilidade) === 1) {
            ativos.push(d[k].componenteId);
          }
        }
        abrir({
          ...m,
          componentesIds: ativos,
        });
      };

      excluir.onclick = async () => {
        if (!confirm(`Excluir ou desativar ${m.hostname}?`)) {
          return;
        }
        const res = await fetch(`/maquinas/deletar/${m.id}/${empresaId}`, {
          method: "DELETE",
        });
        if (res.ok) {
          let msg = "Máquina excluída.";
          if (res.status !== 204) {
            const d = await res.json();
            if (d && d.modo === "desativada") {
              msg = "Máquina apenas desativada pois já possui capturas registradas.";
            }
          }
          mostrar(msg);
          await maquinas();
          notificarAtualizacao();
        } else {
          const d = await res.json();
          mostrar(d.mensagem || "Não foi possível excluir.", true);
        }
      };

      lista.append(tr);
    }
  }

  async function maquinas() {
    try {
      const r = await fetch(
        `/maquinas/listar/${encodeURIComponent(empresaId)}`,
      );
      const dados = await r.json();
      if (!r.ok) {
        throw new Error(dados.mensagem);
      }
      todasMaquinas = dados;

      if (dados.length === 1) {
        document.querySelector("#machine-count").textContent = "1 máquina";
      } else {
        document.querySelector("#machine-count").textContent = `${dados.length} máquinas`;
      }

      renderizarLista();
    } catch (e) {
      lista.innerHTML = `<tr><td colspan="6">${e.message}</td></tr>`;
    }
  }

  if (busca) {
    busca.addEventListener("input", () => {
      paginaAtual = 1;
      renderizarLista();
    });
  }

  btnPrev.onclick = () => {
    if (paginaAtual > 1) {
      paginaAtual -= 1;
      renderizarLista();
    }
  };

  btnNext.onclick = () => {
    paginaAtual += 1;
    renderizarLista();
  };

  document.querySelector("#toggle-form").onclick = () => abrir();
  document.querySelector("#cancel-form").onclick = fecharFormulario;
  document.querySelector("#cancel-form-footer").onclick = fecharFormulario;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const componentesIds = [
      ...form.querySelectorAll("#component-options input:checked"),
    ].map((i) => Number(i.value));
    const dados = {
      hostname: form.hostname.value.trim(),
      so: form.so.value.trim(),
      macAddress: form.macAddress.value.trim(),
      empresaId: Number(empresaId),
      componentesIds,
    };

    if (!componentesIds.length) {
      return mostrar("Selecione ao menos um componente.", true, formFeedback);
    }

    const editando = Boolean(form.id.value);
    let url = "/maquinas/cadastrar";
    let metodo = "POST";
    let msgSucesso = "Máquina cadastrada com limites padrão (80% / 90%).";

    if (editando) {
      url = `/maquinas/editar/${form.id.value}`;
      metodo = "PUT";
      msgSucesso = "Máquina atualizada.";
    }

    const r = await fetch(url, {
      method: metodo,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dados),
    });

    if (r.ok) {
      mostrar(msgSucesso);
      fecharFormulario();
      await maquinas();
      notificarAtualizacao();
    } else {
      const d = await r.json();
      mostrar(d.mensagem || "Não foi possível salvar.", true, formFeedback);
    }
  };

  document.querySelectorAll("[data-user-name]").forEach((e) => {
    e.textContent = sessionStorage.NOME_USUARIO || "Usuário";
  });

  if (!empresaId) {
    mostrar("Faça login para gerenciar máquinas.", true);
  } else {
    componentes()
      .then(maquinas)
      .catch((e) => mostrar(e.message, true));
    carregarSlack().catch((e) => mostrar(e.message, true, feedbackSlack));
  }
})();
