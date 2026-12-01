# Contrato universal de dados

O contrato é JSON UTF-8 versionado. Todos os tempos são RFC 3339/ISO 8601 com offset (`date-time`), valores numéricos não usam strings localizadas e unidades são textos explícitos (`%`, `ms`, `GB`, por exemplo). Campos desconhecidos são rejeitados no envelope para evitar variações silenciosas; extensões devem ser adicionadas em `extensions` com namespace.

Obrigatórios: `contractVersion`, `report`, `company`, `issuedBy`, `issuedAt`, `scope`, `period`, `dataCoverage`, `executiveSummary`, `indicators`, `diagnostics`, `recommendations` e `limitations`. `scope.machines` e `scope.filters` também são obrigatórios, mas podem ser listas vazias quando o escopo realmente não tiver máquina ou filtro. Gráficos, tabelas e histórico são opcionais. `null` só é permitido onde o schema declara, significando valor indisponível; não significa zero.

Gráficos aceitam somente `line`, `bar` e `circular`: linha traz rótulos temporais e séries numéricas; barras trazem categorias e séries; circular traz segmentos numéricos. Tabelas têm colunas declaradas e células escalares; históricos têm intervalo, classificação e valores nomeados. Não há imagens ou conteúdo arbitrário nesses componentes.

Além do schema, validar: `period.end > start`; início/fim de histórico dentro do período e ordenados; números finitos; `minimum <= value <= maximum` quando aplicável; `expectedCaptureCount >= captureCount`; quantidade de valores de cada série igual à de rótulos; colunas e células de cada linha com a mesma dimensão; IDs únicos; e limites de 20 gráficos/tabelas/colunas, 1.000 linhas/históricos e 2.000 pontos por série. O Node valida antes de compor o PDF.

O schema canônico está em [report-payload.v1.schema.json](schema/report-payload.v1.schema.json), e o exemplo em [cpu-report.v1.json](exemplos/cpu-report.v1.json). Mudanças incompatíveis exigem `contractVersion` novo; novos dados opcionais compatíveis entram em `extensions` até uma versão formal.
