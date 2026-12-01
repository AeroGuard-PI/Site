# Arquitetura

O backend Express/CommonJS mantém `Routes → Controllers → Models → Database Config`. `src/database/config.js` centraliza o acesso MySQL. O login conserva o contexto de UI no `sessionStorage`, mas os endpoints de relatório usam a sessão assinada HttpOnly e o middleware `autorizacao.js` para verificar empresa e máquina no servidor.

```text
Dashboard CPU → modal de exportação
              → GET/POST /relatorios/cpu/:maquinaId (download)
              → POST /relatorios/cpu/:maquinaId/slack (envio)
              → autenticação + autorização de máquina
              → relatorioController → models existentes
              → cpuReportService + cpu-analysis.js
              → validação do contrato v1 → reportPdfService (PDFMake)
              ← Buffer PDF em memória
              → resposta PDF ou slackReportService → Slack Web API
```

O serviço `src/services/reportPdfService.js` centraliza geração e estilo, sem consultar MySQL, sessão ou Slack. O adaptador CPU prepara o payload com a mesma biblioteca analítica usada no navegador; consultas ficam nos models e controller. O serviço Slack recebe o buffer e o destino validado, sem recalcular indicadores. O modal ainda não realiza chamadas de envio Slack: isso pertence à Etapa 4C.

## Decisões e viabilidade

- Centralização evita templates e cálculos divergentes. Cada dashboard deve ter seu adaptador, seguindo a CPU como referência.
- PDFMake roda no processo Node, sem serviço separado nem armazenamento local do PDF.
- A autorização é derivada do cookie assinado; IDs do frontend não ampliam o escopo. O envio Slack exige também mapa de canais privado por empresa, independente das preferências de alertas.
- Limites de payload, episódios, concorrência e timeout remoto reduzem o consumo de recursos. O download mantém o contrato existente; os bloqueios do controller são locais ao processo.
- O asset de marca do relatório está em `public/assets/brand/reports/aeroguard-horizontal-pdf.svg`. Não há alteração da identidade visual nem reativação de `visao-geral.html`.
