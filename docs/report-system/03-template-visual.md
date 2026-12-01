# Template visual institucional

O PDF é A4 vertical, fundo claro para impressão, margens laterais de 36 pt e fonte sans legível. Usa o logo oficial horizontal, azul institucional (`--primary`/`--signal`) como acento e texto escuro derivado de `--night`; os valores foram consultados em `public/css/base/tokens.css`. O ambiente operacional continua escuro: o contraste claro é específico ao documento de impressão, não um redesenho da dashboard.

## Estrutura modular

1. cabeçalho: logo, tipo/título, empresa e emissão;
2. contexto: máquinas, filtros, período absoluto e cobertura;
3. resumo executivo e indicadores;
4. diagnósticos/recomendações, gráficos, tabelas e histórico quando existentes;
5. limitações e rodapé com página numeração de página atual/total pelo PDFMake.

O motor PDFMake usa funções compartilhadas para KPIs, diagnósticos e tabelas, com cabeçalho e rodapé recorrentes. Os adaptadores enviam dados estruturados, nunca HTML. Blocos vazios são omitidos; tabelas repetem cabeçalhos e o relatório CPU inicia a análise de sobrecarga em uma nova página. Gráficos `line`, `bar` e `circular` são compostos como SVG interno a partir dos dados estruturados; não há imagens arbitrárias nem acesso a URLs externas.

No frontend, o botão reutiliza `.btn` e variante não destrutiva existente; modal e feedback deverão seguir os padrões documentados de `.panel`, `.form-feedback` e estados desabilitados, sem criar identidade paralela.
