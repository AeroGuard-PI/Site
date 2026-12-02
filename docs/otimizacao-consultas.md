# Otimização de Consultas e Conexões — AeroGuard

Este documento registra os ajustes aplicados para corrigir lentidão nas consultas da dashboard, excesso de conexões simultâneas no MySQL e travamentos silenciosos no polling do front-end (diagnosticados em `DIAGNOSTICO-CONSULTAS.md`).

Todas as alterações foram mantidas o mais simples possível, preservando a arquitetura `Routes → Controllers → Models → Database Config`.

---

## 1. O que foi alterado

### 1.1 Pool de conexões no MySQL (`Site/src/database/config.js`)
- **Antes:** cada chamada de `executar()` e `executarTransacao()` abria uma conexão nova com `mysql.createConnection()` e fechava ao terminar. Uma única carga da dashboard abria até 7 conexões.
- **Depois:** criado um `mysql.createPool()` único com `connectionLimit: 10` e `connectTimeout: 10000`.
  - `executar()` usa `pool.query(...)` diretamente.
  - `executarTransacao()` usa `pool.getConnection(...)` e devolve a conexão ao pool com `conexao.release()`.

### 1.2 Filtros de janela temporal e limite de linhas (`Site/src/models/monitoramentoModel.js` e `Site/src/controllers/monitoramentoController.js`)
- `ultimasMetricas`: adicionado `AND cp.data_hora >= NOW() - INTERVAL 1 DAY` para evitar varredura completa do histórico.
- `maximosHistoricos`: adicionado `AND cp.data_hora >= NOW() - INTERVAL 30 DAY` para limitar a janela consultada.
- `visaoGeral` (`monitoramentoController.js`): adicionado limite de `500` registros nas chamadas de `seriePorComponente` (CPU, Memória e Disco) para evitar payloads de ~20 MB em JSON.

### 1.3 Timeout no polling do front-end
- Adicionado `{ signal: AbortSignal.timeout(10000) }` nas chamadas `fetch(...)` de:
  - `Site/public/js/dashboard.js`
  - `Site/public/js/cpu.js`
  - `Site/public/js/analise-preditiva.js`
  - `Site/public/js/visao-geral.js`
- Se uma requisição passar de 10 segundos sem resposta, o navegador cancela automaticamente, entra no bloco `finally`, libera a trava (`carregando = false` / `loading = false`) e permite o próximo ciclo do `setInterval`.

### 1.4 Índices no MySQL (`BancodeDados/01-scriptBD.sql` e `BancodeDados-henrique/04-insights-preditivos.sql`)
- Adicionados dois índices secundários para evitar *full table scan*:
  ```sql
  CREATE INDEX idx_captura_data_maquina_comp
      ON captura (data_hora, maquina_id, componentes_id);

  CREATE INDEX idx_alerta_data
      ON historico_alerta (data_hora, id);
  ```

---

## 2. Como reverter (caso necessário)

Cada alteração é independente e pode ser revertida isoladamente:

1. **Pool de conexões (`Site/src/database/config.js`):**
   - Trocar `mysql.createPool(...)` de volta para `mysql.createConnection(mySqlConfig)` dentro de `executar()` e `executarTransacao()`, substituindo `conexao.release()` por `conexao.end()`.
2. **Filtros de data e limite (`monitoramentoModel.js` / `monitoramentoController.js`):**
   - Remover as linhas `AND cp.data_hora >= NOW() - INTERVAL 1 DAY` e `AND cp.data_hora >= NOW() - INTERVAL 30 DAY`.
   - Remover o argumento `500` nas chamadas `seriePorComponente(...)` em `visaoGeral`.
3. **Timeout no front-end:**
   - Remover o segundo parâmetro `{ signal: AbortSignal.timeout(10000) }` nos arquivos `dashboard.js`, `cpu.js`, `analise-preditiva.js` e `visao-geral.js`.
4. **Índices no MySQL:**
   - Remover as duas instruções `CREATE INDEX` de `BancodeDados-henrique/04-insights-preditivos.sql`.
   - Em bancos já existentes, executar como usuário com permissão `INDEX`:
     ```sql
     DROP INDEX idx_captura_data_maquina_comp ON captura;
     DROP INDEX idx_alerta_data ON historico_alerta;
     ```

---

## 3. Prompt para verificar sua branch com um agente de IA

Se você está desenvolvendo outra tela/branch e quer garantir que suas consultas estão compatíveis e aproveitando as otimizações da `main`, copie e envie o prompt abaixo para o seu agente:

```text
Leia o arquivo Site/docs/otimizacao-consultas.md na branch main para entender as otimizações recentes do AeroGuard (createPool no config.js, índices em captura e historico_alerta, filtros de janela temporal e AbortSignal.timeout(10000) no front-end).

Com base nisso, analise apenas os arquivos que eu alterei na minha branch atual e responda de forma direta:
1. Alguma alteração minha pode dar conflito ou erro com o createPool, com os novos índices ou com a main?
2. Minhas queries em captura ou historico_alerta filtram por data_hora (para aproveitar idx_captura_data_maquina_comp e idx_alerta_data) e evitam retornar volume excessivo de linhas?
3. Meus fetch() dentro de setInterval usam { signal: AbortSignal.timeout(10000) } para não travar a tela?
4. Se precisar ajustar algo, me mostre a mudança mais simples possível sem mudar a arquitetura Routes -> Controllers -> Models.
```
