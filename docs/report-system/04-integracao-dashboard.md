# Integração das dashboards

A análise de CPU é a referência implementada; outras dashboards devem reutilizar o motor PDF e adaptar seus dados sem duplicar a composição do documento. O modal CPU e seus estilos são a referência de interface.

1. O botão de exportação fica no canto superior direito do cabeçalho operacional.
2. O modal mostra máquina, período e referência temporal, com opções **Baixar PDF** e **Enviar pelo Slack**. Não permite editar empresa ou canal arbitrário.
3. O cliente captura filtros, referência e episódios arquivados a partir da última resposta válida, bloqueia ações durante a exportação e envia uma requisição. O download está implementado; o acionamento do endpoint Slack no modal será feito na Etapa 4C.
4. O backend deriva a empresa e o usuário da sessão verificada, autoriza a máquina, valida filtros e recarrega dados pelos models. O adaptador retorna o contrato v1. O servidor nunca utiliza IDs enviados pelo cliente para ampliar o escopo.

A referência temporal congela a janela analisada, mas os dados e limites são consultados a cada requisição. O payload registra cobertura, lacunas, dados ausentes e arquivamento. A geração em memória é limitada a um relatório por processo. Não há idempotência persistente nem cancelamento de processamento no servidor; não reenviar automaticamente pedidos Slack de resultado incerto. O modal deverá mostrar confirmação somente após HTTP 200 e permitir recuperar erros sem perder os filtros.
