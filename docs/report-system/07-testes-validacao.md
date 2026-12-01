# Testes e validação

## Automatizados

- schema: payload válido, campos obrigatórios, datas/intervalos, limites e rejeição de conteúdo/ID inválido;
- adapters: consultas sempre recebem empresa autorizada e mantêm filtros/instante fixos;
- CPU: testes atuais (`npm test`) mais paridade dos resultados entre a dashboard e payload;
- PDFMake: contrato, PDF válido, concorrência, seções opcionais, lacunas e gráficos com zero;
- Slack (`test/slack-report.test.js`): mapa privado, token ausente/inválido, URL segura, fluxo completo, falhas nas três operações, timeout, rate limiting, concorrência, isolamento HTTP, PDF real com Slack simulado, filtros, arquivamento e regressão do download;
- segurança: tentativa de trocar empresa/usuário/canal, injeção em textos e bloqueio de concorrência e ausência de retry automático (sem idempotência persistente).

## Manual e operacional

Validar desktop e breakpoints existentes: botão no topo, modal acessível, foco, loading, erro e sem sobreposição. Renderizar relatórios de uma e múltiplas páginas, sem dados, séries com lacuna e tabela extensa; conferir logo, contraste impresso, cabeçalhos repetidos e paginação. Medir tempo/memória na EC2 com concorrência configurada. Rodar `git diff --check` e `npm test` antes da entrega.

Execute `SESSION_SECRET=teste-seguro npm test` para a suíte automatizada. Na Etapa 4A, as consultas são simuladas nos testes de rota; não são necessárias credenciais Slack ou acesso MySQL real. O envio real e a homologação AWS são validações posteriores.
