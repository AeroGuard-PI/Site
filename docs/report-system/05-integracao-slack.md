# Integração Slack — Etapa 4A

## Estado atual

O backend CPU possui envio manual de PDF por `POST /relatorios/cpu/:maquinaId/slack`. A opção Slack do modal permanece desabilitada até a Etapa 4C. A Etapa 4B configura o aplicativo e a 4D verifica o envio real. Não há envio automático de alertas nesta implementação.

`src/controllers/relatorioController.js` compartilha geração, filtros e autorização entre download e Slack. `src/services/slackReportService.js` usa `fetch` nativo do Node 20+, sem SDK, processo adicional, webhook ou arquivos temporários.

## Configuração privada

1. Crie e instale um aplicativo Slack no workspace, com o escopo de bot `files:write`. Adicione o bot ao canal destinado à empresa. Use canais privados com membros autorizados quando os relatórios forem confidenciais.
2. Configure `SLACK_BOT_TOKEN` no `.env` local ou no ambiente/secret manager do container Node. O token deve ser do bot instalado naquele workspace. Não publique o token, não use variáveis públicas e não faça commit do `.env`.
3. Cadastre o ID do canal de PDFs em `configuracao_slack.canal_relatorios` para a empresa correta. Use o ID iniciado por C ou G, e não o nome `#canal`. O campo é opcional e exclusivo por empresa; `NULL` deixa o envio manual sem destino autorizado.

```sql
-- Exemplo: confirme a empresa antes de atualizar sua configuração existente.
UPDATE configuracao_slack
SET canal_relatorios = 'C00000002'
WHERE empresa_id = 2;
```

Se a empresa ainda não possuir configuração, cadastre uma linha com `ativo = 0` e o canal de relatórios, preservando os valores padrão dos alertas até que sejam configurados. Instâncias existentes precisam receber o novo campo antes de ativar esta versão do serviço.

O campo `canal` continua sendo usado pelos coletores. O envio manual consulta somente `canal_relatorios`, sem depender de `ativo`, `modo`, `nivel_minimo` ou `cooldown_min`. A sessão assinada determina a empresa e a máquina; o banco determina o destino. O cadastro legado `GET/PUT /empresas/slack/:id` continua tratando somente preferências de alertas e não altera o canal de relatórios. A proteção dessas rotas legadas permanece uma pendência antes de produção.

## Contrato HTTP

```http
POST /relatorios/cpu/7/slack?periodo=1h&referencia=2026-11-30T15%3A00%3A00Z
Content-Type: application/json
Cookie: aeroguard_session=<sessão autenticada>

{"archivedCaptureIds":["121"]}
```

A autenticação usa o cookie HttpOnly já existente; o servidor ignora empresa, usuário, token ou canal fornecidos no corpo ou query. A validação da máquina ocorre antes da geração. O mesmo adaptador da CPU e o mesmo PDFMake são usados para download e Slack; a consulta é executada novamente no instante de cada pedido, portanto alterações tardias nos dados ou limites podem mudar o documento.

Sucesso: HTTP 200 e `{"mensagem":"Relatório enviado pelo Slack."}` somente após confirmação da finalização com o ID do arquivo esperado. A resposta não contém token, canal, URL de upload, ID de arquivo ou PDF. Erros Slack incluem `mensagem` e `codigo` estável; demais erros preservam o contrato atual do relatório.

## Fluxo oficial de upload

1. `files.getUploadURLExternal` recebe nome e tamanho em bytes, via formulário URL-encoded e autenticação Bearer.
2. O serviço valida HTTPS, host exato `files.slack.com`, caminho `/upload/v1/` e ID de arquivo. Transfere os bytes diretamente, sem enviar o token à URL temporária.
3. `files.completeUploadExternal` recebe o ID retornado, título e canal ID autorizado. Não usa `files.upload` nem segue redirecionamentos.

Referências oficiais: [getUploadURLExternal](https://docs.slack.dev/reference/methods/files.getUploadURLExternal/), [completeUploadExternal](https://docs.slack.dev/reference/methods/files.completeUploadExternal/) e [Working with files](https://docs.slack.dev/messaging/working-with-files/).

## Erros, concorrência e auditoria

- 400: filtros ou arquivamento inválidos; 401: sessão ausente/inválida; 403: máquina, emissor, destino não autorizado.
- 422: limite de episódios ou PDF vazio/excede 10 MiB para Slack; 429: rate limiting, com `Retry-After` retornado pelo Slack (ou 60 s na ausência de valor válido).
- 503: configuração/credenciais indisponíveis, gerador ou envio ocupado; 502: erro remoto, canal inacessível ou entrega de resultado incerto; 504: timeout antes da finalização; 500: falha interna.
- Timeout de 15 s para cada operação HTTP, inclusive leitura do corpo. Se a finalização não puder ser confirmada, a mensagem pede que o usuário confira o canal antes de reenviar. Não há retries automáticos nem garantia de idempotência persistente.
- Um bloqueio global do controller é adquirido antes das consultas e mantido até o fim da geração/download/envio. Enquanto um envio estiver em andamento, outras exportações recebem 503 com `Retry-After: 5`, evitando vários buffers em memória na EC2. O serviço também bloqueia concorrência por empresa/canal; ambos liberam o bloqueio em `finally`.
- Logs de sucesso/falha do fluxo Slack registram apenas resultado, código interno e IDs internos de empresa, usuário e máquina. Nenhum token, canal, URL, corpo remoto ou documento é registrado. Não há tabela de auditoria, fila ou histórico persistente.

## Limitações e próximas etapas

Um único token atende canais autorizados dentro do workspace do bot; workspaces independentes exigem futura configuração de credenciais por empresa. Bloqueios são locais a um processo Node. Não há retry ou deduplicação persistente; novas requisições depois da conclusão podem gerar novo envio. Esta configuração acrescenta somente `canal_relatorios` à tabela existente; não cria serviço, tabela ou tela. O instalador deve fornecer o token e o segredo de sessão, sem um mapa de canais no ambiente. Testes HTTP usam a geração real de PDF, models simulados e chamadas Slack simuladas; o envio real será validado somente após configurar o aplicativo.
