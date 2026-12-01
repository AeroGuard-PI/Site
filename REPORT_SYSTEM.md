# Report System AeroGuard

Índice central da arquitetura de relatórios. Esta documentação é obrigatória antes de criar ou alterar exportações de PDF, integrações de Slack ou adaptadores de dashboard.

## Escopo atual

O motor centralizado usa PDFMake no backend Node.js e gera PDFs em memória sob demanda. Não há serviço independente, container ou dependência nativa de renderização.

## Roadmap

1. Fase 2: motor PDFMake centralizado e relatório CPU de referência.
2. Fase 3: autorização server-side e integração da Análise de CPU com importação direta de `cpu-analysis.js` pelo Node.
3. Fase 4: backend de envio Slack implementado (4A); configuração do aplicativo (4B), ativação do modal (4C) e envio real (4D) pendentes.
4. Fase 5: documentação de integração para dashboards.
5. Fase 6: infraestrutura e homologação AWS.

## Documentos

1. [Arquitetura](docs/report-system/01-arquitetura.md)
2. [Contrato universal de dados](docs/report-system/02-contrato-dados.md)
3. [Template visual](docs/report-system/03-template-visual.md)
4. [Integração de dashboards](docs/report-system/04-integracao-dashboard.md)
5. [Integração Slack](docs/report-system/05-integracao-slack.md)
6. [Referência: análise de CPU](docs/report-system/06-exemplo-cpu.md)
7. [Testes e validação](docs/report-system/07-testes-validacao.md)
8. [Infraestrutura](docs/report-system/08-infraestrutura.md)

Artefatos versionados: [JSON Schema](docs/report-system/schema/report-payload.v1.schema.json) e [exemplo CPU](docs/report-system/exemplos/cpu-report.v1.json).

## Regra de implementação

O Node.js valida o payload, compõe o documento e retorna um `Buffer` PDF. O motor em `src/services/reportPdfService.js` não acessa MySQL, sessão, Slack ou regras analíticas.

## Sessão server-side

Defina `SESSION_SECRET` antes de iniciar a aplicação: gere-o com `openssl rand -base64 48` e configure-o no `.env` local ou como segredo no ambiente Docker/Compose (`SESSION_SECRET=...`). Em produção HTTPS atrás de proxy, defina também `TRUST_PROXY=1` para que Express determine `req.secure` de forma confiável. Logout expira o cookie; tokens copiados antes do logout permanecem válidos até a expiração atual.

## Uso pelos integrantes

Monte um payload conforme o Schema v1 e chame `generateReportPdf(payload)`. O resultado é um `Promise<Buffer>` pronto para download ou envio pelo serviço Slack autorizado. Use `npm run report:demo` para gerar `output/pdf/cpu-demo.pdf`; execute `npm test` para a suíte Node.

## Envio Slack

`POST /relatorios/cpu/:maquinaId/slack` usa os mesmos filtros e corpo do POST de download. Configure apenas `SLACK_BOT_TOKEN` no ambiente privado do backend, com escopo `files:write`. O ID do canal de PDFs fica em `configuracao_slack.canal_relatorios`, por empresa. O envio manual é independente da configuração de alertas na página Máquinas. Sem configuração, o download permanece funcional. Consulte [Integração Slack](docs/report-system/05-integracao-slack.md) para configuração do canal, segurança, erros, limitações e etapas de ativação.
