# Infraestrutura

O sistema de relatórios executa no mesmo processo Node.js do AeroGuard, com PDFMake. O `Dockerfile` atual usa Node 20 Alpine; não há serviço de renderização separado, navegador headless ou dependência nativa adicional. A homologação AWS e o ajuste do instalador Compose permanecem etapas posteriores.

Configure `SESSION_SECRET` persistente no serviço do site (gere com `openssl rand -base64 48`), e `TRUST_PROXY=1` apenas se a topologia HTTPS realmente confiar em um proxy intermediário. Não exponha credenciais em código público, logs, payload ou imagem Docker.

Para Slack, injete `SLACK_BOT_TOKEN` e `SLACK_CHANNELS_JSON` no ambiente do container Node, seguindo [Integração Slack](05-integracao-slack.md). Por exemplo, no bloco `environment` do serviço do site de um Compose existente:

```yaml
environment:
  SESSION_SECRET: ${SESSION_SECRET:?Configure SESSION_SECRET}
  SLACK_BOT_TOKEN: ${SLACK_BOT_TOKEN:-}
  SLACK_CHANNELS_JSON: ${SLACK_CHANNELS_JSON:-}
```

As variáveis devem vir de um arquivo de ambiente privado ou secret manager no host, nunca do repositório. Esse trecho é referência para a etapa de instalação, não uma alteração do Compose atual. O container precisa de saída HTTPS para `slack.com` e `files.slack.com`; nenhum novo serviço ou porta de entrada é necessário. Sem credenciais Slack o site e os downloads permanecem disponíveis.

O motor PDF limita o payload a 10 MiB, o adaptador CPU limita episódios a 1.000 e os gráficos temporais a 240 intervalos. Slack limita o buffer de saída a 10 MiB e cada chamada remota a 15 s. O controller mantém uma exportação por processo, inclusive durante o envio, e o serviço Slack possui proteção por empresa/canal. Não há persistência local de PDF. A rota `/saude` existente verifica o banco sem renderizar documentos.

Medir consumo de RAM, CPU e latência na EC2 com carga real antes de ajustar limites. O timeout Slack não limita o tempo de consultas MySQL ou renderização PDF; não há prazo total garantido para a requisição. A implantação real e as credenciais não foram testadas na Etapa 4A.
