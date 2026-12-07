(() => {
  "use strict";

  const formLogin = document.querySelector("#login-form");

  if (formLogin) {
    formLogin.addEventListener("submit", (event) => {
      event.preventDefault();

      const feedback = formLogin.querySelector("[data-form-feedback]");
      const exibirFeedback = (mensagem, sucesso = false) => {
        if (!feedback) return;
        feedback.textContent = mensagem;
        feedback.classList.add("is-visible");
        if (sucesso) {
          feedback.style.color = "#4ade80";
        } else {
          feedback.style.color = "#f87171";
        }
      };

      const email = formLogin.querySelector('[name="email"]').value.trim();
      const senha = formLogin.querySelector('[name="senha"]').value;

      if (!email || !senha) {
        exibirFeedback("Preencha todos os campos.");
        return;
      }

      exibirFeedback("Autenticando...");

      fetch("/usuarios/autenticar", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          emailServer: email,
          senhaServer: senha,
        }),
      })
        .then((resposta) => {
          if (resposta.ok) {
            resposta.json().then((dados) => {
              sessionStorage.ID_USUARIO = dados.id;
              sessionStorage.NOME_USUARIO = dados.nome;
              sessionStorage.EMAIL_USUARIO = dados.email;
              sessionStorage.EMPRESA_ID = dados.empresaId;
              sessionStorage.CARGO_ID = dados.cargoId;
              sessionStorage.CARGO_NOME = dados.cargoNome || "";
              if (dados.isAdmin) {
                sessionStorage.IS_ADMIN = "1";
              } else {
                sessionStorage.IS_ADMIN = "0";
              }

              exibirFeedback("Login realizado com sucesso! Entrando...", true);
              setTimeout(() => {
                window.location.href = "dashboard.html";
              }, 1000);
            });
          } else {
            resposta.text().then((textoErro) => {
              exibirFeedback(textoErro || "E-mail ou senha inválidos.");
            });
          }
        })
        .catch((erro) => {
          console.error("Erro no login:", erro);
          exibirFeedback("Erro de conexão com o servidor.");
        });
    });
  }

  document.querySelectorAll("[data-admin-only]").forEach((elemento) => {
    elemento.hidden = sessionStorage.IS_ADMIN !== "1";
  });

  document.querySelectorAll(".btn--logout").forEach((link) => link.addEventListener("click", () => fetch("/usuarios/logout", { method: "POST", credentials: "same-origin" })));

  const URL_SUPORTE_JIRA = "https://aeroguard-sptech.atlassian.net/servicedesk/customer/portal/1";

  function inserirBotaoSuporte() {
    const rodapesSidebar = document.querySelectorAll(".sidebar__bottom");

    for (let i = 0; i < rodapesSidebar.length; i++) {
      const rodape = rodapesSidebar[i];

      if (rodape.querySelector(".btn-suporte")) {
        continue;
      }

      const linkSuporte = document.createElement("a");
      linkSuporte.className = "btn-suporte";
      linkSuporte.href = URL_SUPORTE_JIRA;
      linkSuporte.target = "_blank";
      linkSuporte.rel = "noopener noreferrer";
      linkSuporte.setAttribute("aria-label", "Acionar suporte no Jira");
      linkSuporte.title = "Acionar suporte";

      linkSuporte.innerHTML =
        '<svg class="btn-suporte__icone" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<circle cx="12" cy="12" r="9"></circle>' +
        '<circle cx="12" cy="12" r="3.5"></circle>' +
        '<path d="M5.7 5.7l3.8 3.8M14.5 14.5l3.8 3.8M18.3 5.7l-3.8 3.8M9.5 14.5l-3.8 3.8"></path>' +
        "</svg>" +
        '<span class="btn-suporte__texto">Suporte</span>';

      const botaoSair = rodape.querySelector(".btn--logout");

      if (botaoSair) {
        rodape.insertBefore(linkSuporte, botaoSair);
      } else {
        rodape.appendChild(linkSuporte);
      }
    }
  }

  inserirBotaoSuporte();

  if (window.location.pathname.endsWith("cadastro-funcionarios.html") && sessionStorage.IS_ADMIN !== "1") {
    if (sessionStorage.ID_USUARIO) {
      window.location.href = "dashboard.html";
    } else {
      window.location.href = "login.html";
    }
    return;
  }

  document.querySelectorAll("[data-user-name]").forEach((elemento) => {
    elemento.textContent = sessionStorage.NOME_USUARIO || "Usuário";
  });

  document.querySelectorAll("[data-toggle-password]").forEach((button) => {
    button.addEventListener("click", () => {
      const campoControle = button.closest(".field__control");
      if (!campoControle) return;
      const input = campoControle.querySelector("[data-password]");
      if (!input) return;

      if (input.type === "password") {
        input.type = "text";
        button.textContent = "Ocultar";
        button.setAttribute("aria-label", "Ocultar senha");
      } else {
        input.type = "password";
        button.textContent = "Mostrar";
        button.setAttribute("aria-label", "Mostrar senha");
      }
    });
  });

  const onlyDigits = (value) => value.replace(/\D/g, "");

  document.querySelectorAll("[data-cpf]").forEach((input) => {
    input.addEventListener("input", () => {
      const digits = onlyDigits(input.value).slice(0, 11);
      input.value = digits
        .replace(/(\d{3})(\d)/, "$1.$2")
        .replace(/(\d{3})(\d)/, "$1.$2")
        .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
    });
  });

  document.querySelectorAll("[data-phone]").forEach((input) => {
    input.addEventListener("input", () => {
      const digits = onlyDigits(input.value).slice(0, 11);
      if (digits.length <= 10) {
        input.value = digits
          .replace(/^(\d{2})(\d)/, "($1) $2")
          .replace(/(\d{4})(\d)/, "$1-$2");
      } else {
        input.value = digits
          .replace(/^(\d{2})(\d)/, "($1) $2")
          .replace(/(\d{5})(\d)/, "$1-$2");
      }
    });
  });

  document.querySelectorAll("[data-not-ready]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const feedback = document.querySelector("[data-form-feedback]");
      if (feedback) {
        feedback.textContent =
          "A recuperação de senha precisa ser conectada ao serviço de autenticação.";
        feedback.classList.add("is-visible");
      }
    });
  });
})();
