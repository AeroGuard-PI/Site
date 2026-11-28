var database = require("../database/config");

function listarMaquinas(empresaId) {
    return database.executar(
        "SELECT id, hostname FROM maquina WHERE fkEmpresa = ? ORDER BY hostname, id",
        [empresaId]
    );
}

function ultimasMetricas(empresaId, maquinaId) {
    var filtros = "m.fkEmpresa = ?";
    var parametros = [empresaId];
    if (maquinaId) { filtros += " AND m.id = ?"; parametros.push(maquinaId); }
    var instrucaoSql = `
        SELECT nome, valor, unidade_medida AS unidade, data_hora, hostname
        FROM (
            SELECT c.nome, cp.valor, cp.unidade_medida, cp.data_hora, m.hostname,
                ROW_NUMBER() OVER (PARTITION BY cp.componentes_id, cp.unidade_medida ORDER BY cp.data_hora DESC, cp.id DESC) AS posicao
            FROM captura cp
            JOIN maquina m ON m.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            WHERE ${filtros} AND c.nome IN ('CPU', 'Memória', 'Disco', 'Rede')
        ) ultimas
        WHERE posicao = 1
        ORDER BY nome, unidade`;
    return database.executar(instrucaoSql, parametros);
}

function seriePorComponente(empresaId, maquinaId, componente, dataInicial, limite) {
    var filtros = "m.fkEmpresa = ? AND c.nome = ? AND cp.data_hora >= ?";
    var parametros = [empresaId, componente, dataInicial];
    if (maquinaId) { filtros += " AND m.id = ?"; parametros.push(maquinaId); }
    var instrucaoSql = `
        SELECT cp.valor, cp.unidade_medida AS unidade, cp.data_hora, m.hostname
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        WHERE ${filtros}
        ORDER BY cp.data_hora DESC, cp.id DESC`;
    if (limite) {
        instrucaoSql += " LIMIT ?";
        parametros.push(limite);
    }
    return database.executar(instrucaoSql, parametros);
}

function disponibilidadePorEmpresa(empresaId) {
    var instrucaoSql = `
        SELECT m.id, m.hostname, MIN(cm.disponibilidade) AS disponibilidade
        FROM maquina m
        LEFT JOIN configuracao_maquina cm ON cm.maquina_captura_id = m.id
        WHERE m.fkEmpresa = ?
        GROUP BY m.id, m.hostname
        ORDER BY m.hostname, m.id`;
    return database.executar(instrucaoSql, [empresaId]);
}

function alertasRecentes(empresaId) {
    var instrucaoSql = `
        SELECT ha.id, ha.data_hora, d.nivel_alerta, m.hostname, c.nome AS componente,
            cp.valor, cp.unidade_medida AS unidade
        FROM historico_alerta ha
        JOIN captura cp ON cp.id = ha.maquina_captura_id
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        JOIN discretizacao d ON d.id = ha.discretizacao_id
        WHERE m.fkEmpresa = ?
        ORDER BY ha.data_hora DESC, ha.id DESC
        LIMIT 5`;
    return database.executar(instrucaoSql, [empresaId]);
}

function maximosHistoricos(empresaId) {
    var instrucaoSql = `
        SELECT nome, valor, unidade, data_hora, hostname
        FROM (
            SELECT c.nome, cp.valor, cp.unidade_medida AS unidade, cp.data_hora, m.hostname,
                ROW_NUMBER() OVER (
                    PARTITION BY cp.componentes_id, cp.unidade_medida
                    ORDER BY cp.valor DESC, cp.data_hora DESC, cp.id DESC
                ) AS posicao
            FROM captura cp
            JOIN maquina m ON m.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            WHERE m.fkEmpresa = ?
                AND c.nome IN ('CPU', 'Memória', 'Disco', 'Rede')
        ) classificadas
        WHERE posicao = 1
        ORDER BY nome, unidade`;
    return database.executar(instrucaoSql, [empresaId]);
}

function serieCpu(empresaId, maquinaId, dataInicial, dataFinal) {
    var filtros = "m.fkEmpresa = ? AND c.nome = 'CPU' AND cp.data_hora >= ? AND cp.data_hora < ?";
    var parametros = [empresaId, dataInicial, dataFinal];
    if (maquinaId) { filtros += " AND m.id = ?"; parametros.push(maquinaId); }
    return database.executar(`
        SELECT cp.id, cp.valor, cp.unidade_medida AS unidade, cp.data_hora, m.id AS maquina_id, m.hostname
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        WHERE ${filtros}
        ORDER BY cp.data_hora ASC, cp.id ASC`, parametros);
}

function limitesCpu(empresaId, maquinaId) {
    var filtros = "m.fkEmpresa = ? AND c.nome = 'CPU'";
    var parametros = [empresaId];
    if (maquinaId) { filtros += " AND m.id = ?"; parametros.push(maquinaId); }
    return database.executar(`
        SELECT d.limite, d.nivel_alerta
        FROM discretizacao d
        JOIN configuracao_maquina cm ON cm.id = d.config_maquina_id
        JOIN maquina m ON m.id = cm.maquina_captura_id
        JOIN componentes c ON c.id = cm.componentes_id
        WHERE ${filtros}
        ORDER BY d.limite ASC, d.id ASC`, parametros);
}

function alertasCpu(empresaId, maquinaId, dataInicial, dataFinal) {
    var filtros = "m.fkEmpresa = ? AND c.nome = 'CPU' AND ha.data_hora >= ? AND ha.data_hora < ?";
    var parametros = [empresaId, dataInicial, dataFinal];
    if (maquinaId) { filtros += " AND m.id = ?"; parametros.push(maquinaId); }
    return database.executar(`
        SELECT DISTINCT ha.id, ha.data_hora, d.nivel_alerta, d.limite, cp.id AS captura_id,
            cp.valor, cp.unidade_medida AS unidade, m.hostname
        FROM historico_alerta ha
        JOIN captura cp ON cp.id = ha.maquina_captura_id
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        JOIN discretizacao d ON d.id = ha.discretizacao_id
        WHERE ${filtros}
        ORDER BY ha.data_hora DESC, ha.id DESC
        LIMIT 10`, parametros);
}

function previsoesPorEmpresa(empresaId) {
    // CROSS JOIN com LEFT JOIN garante que os 3 recursos apareçam mesmo antes do primeiro ciclo do worker.
    var instrucaoSql = `
        SELECT m.id AS maquina_id, m.hostname, m.so,
            c.id AS componentes_id, c.nome AS componente,
            pr.uso_atual, pr.taxa_hora, pr.limite_alerta,
            pr.minutos_restantes, pr.estado, pr.diagnostico, pr.atualizado_em
        FROM maquina m
        CROSS JOIN componentes c
        LEFT JOIN previsao_recurso pr
            ON pr.maquina_id = m.id AND pr.componentes_id = c.id
        WHERE m.fkEmpresa = ?
          AND c.nome IN ('CPU', 'Memória', 'Disco')
        ORDER BY m.hostname ASC, m.id ASC, FIELD(c.nome, 'Memória', 'CPU', 'Disco')`;
    return database.executar(instrucaoSql, [empresaId]);
}

function serieMinutoPorMaquina(empresaId, maquinaId, horas) {
    var janelaHoras = horas;
    if (!janelaHoras) {
        janelaHoras = 3;
    }

    var instrucaoSql = `
        SELECT c.nome AS componente,
            DATE_FORMAT(cp.data_hora, '%Y-%m-%d %H:%i:00') AS minuto,
            ROUND(AVG(cp.valor), 2) AS valor
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        WHERE m.fkEmpresa = ?
          AND m.id = ?
          AND c.nome IN ('CPU', 'Memória', 'Disco')
          AND cp.unidade_medida = '%'
          AND cp.data_hora >= NOW() - INTERVAL ? HOUR
        GROUP BY c.nome, DATE_FORMAT(cp.data_hora, '%Y-%m-%d %H:%i:00')
        ORDER BY minuto ASC`;
    return database.executar(instrucaoSql, [empresaId, maquinaId, janelaHoras]);
}

function exposicaoRisco24h(empresaId, maquinaId) {
    var instrucaoSql = `
        SELECT
            (
                SELECT COUNT(DISTINCT DATE_FORMAT(cp.data_hora, '%Y-%m-%d %H:%i'))
                FROM captura cp
                JOIN maquina m ON m.id = cp.maquina_id
                JOIN componentes c ON c.id = cp.componentes_id
                LEFT JOIN (
                    SELECT cm.maquina_captura_id,
                           cm.componentes_id,
                           MIN(d.limite) AS limite
                    FROM discretizacao d
                    JOIN configuracao_maquina cm ON cm.id = d.config_maquina_id
                    WHERE d.nivel_alerta = 'ALERTA'
                    GROUP BY cm.maquina_captura_id, cm.componentes_id
                ) lim ON lim.maquina_captura_id = cp.maquina_id
                     AND lim.componentes_id = cp.componentes_id
                WHERE m.fkEmpresa = ?
                  AND m.id = ?
                  AND c.nome IN ('CPU', 'Memória', 'Disco')
                  AND cp.unidade_medida = '%'
                  AND cp.data_hora >= NOW() - INTERVAL 24 HOUR
                  AND cp.valor >= COALESCE(lim.limite, 80)
            ) AS minutos_em_risco,
            (
                SELECT COUNT(DISTINCT ha.id)
                FROM historico_alerta ha
                JOIN captura cp ON cp.id = ha.maquina_captura_id
                JOIN maquina m ON m.id = cp.maquina_id
                WHERE m.fkEmpresa = ?
                  AND m.id = ?
                  AND ha.data_hora >= NOW() - INTERVAL 24 HOUR
            ) AS alertas_24h,
            (
                SELECT ROUND(MAX(cp.valor), 1)
                FROM captura cp
                JOIN maquina m ON m.id = cp.maquina_id
                JOIN componentes c ON c.id = cp.componentes_id
                WHERE m.fkEmpresa = ?
                  AND m.id = ?
                  AND c.nome IN ('CPU', 'Memória', 'Disco')
                  AND cp.unidade_medida = '%'
                  AND cp.data_hora >= NOW() - INTERVAL 24 HOUR
            ) AS pico_24h`;
    return database.executar(instrucaoSql, [empresaId, maquinaId, empresaId, maquinaId, empresaId, maquinaId]);
}

function exposicaoRisco24hEmpresa(empresaId) {
    var instrucaoSql = `
        SELECT
            m.id AS maquina_id,
            COALESCE(cap.minutos_em_risco, 0) AS minutos_em_risco,
            COALESCE(al.alertas_24h, 0) AS alertas_24h,
            cap.pico_24h
        FROM maquina m
        LEFT JOIN (
            SELECT cp.maquina_id,
                   COUNT(DISTINCT CASE
                       WHEN cp.valor >= COALESCE(lim.limite, 80)
                       THEN DATE_FORMAT(cp.data_hora, '%Y-%m-%d %H:%i')
                   END) AS minutos_em_risco,
                   ROUND(MAX(cp.valor), 1) AS pico_24h
            FROM captura cp
            JOIN maquina m2 ON m2.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            LEFT JOIN (
                SELECT cm.maquina_captura_id,
                       cm.componentes_id,
                       MIN(d.limite) AS limite
                FROM discretizacao d
                JOIN configuracao_maquina cm ON cm.id = d.config_maquina_id
                WHERE d.nivel_alerta = 'ALERTA'
                GROUP BY cm.maquina_captura_id, cm.componentes_id
            ) lim ON lim.maquina_captura_id = cp.maquina_id
                 AND lim.componentes_id = cp.componentes_id
            WHERE m2.fkEmpresa = ?
              AND c.nome IN ('CPU', 'Memória', 'Disco')
              AND cp.unidade_medida = '%'
              AND cp.data_hora >= NOW() - INTERVAL 24 HOUR
            GROUP BY cp.maquina_id
        ) cap ON cap.maquina_id = m.id
        LEFT JOIN (
            SELECT cp.maquina_id,
                   COUNT(DISTINCT ha.id) AS alertas_24h
            FROM historico_alerta ha
            JOIN captura cp ON cp.id = ha.maquina_captura_id
            JOIN maquina m3 ON m3.id = cp.maquina_id
            WHERE m3.fkEmpresa = ?
              AND ha.data_hora >= NOW() - INTERVAL 24 HOUR
            GROUP BY cp.maquina_id
        ) al ON al.maquina_id = m.id
        WHERE m.fkEmpresa = ?`;
    return database.executar(instrucaoSql, [empresaId, empresaId, empresaId]);
}

function variacao1hEmpresa(empresaId) {
    var instrucaoSql = `
        WITH por_minuto AS (
            SELECT cp.maquina_id,
                   c.nome AS componente,
                   MIN(cp.data_hora) AS minuto,
                   AVG(cp.valor) AS media_valor
            FROM captura cp
            JOIN maquina m ON m.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            WHERE m.fkEmpresa = ?
              AND c.nome IN ('CPU', 'Memória', 'Disco')
              AND cp.unidade_medida = '%'
              AND cp.data_hora >= NOW() - INTERVAL 90 MINUTE
            GROUP BY cp.maquina_id, c.nome, DATE_FORMAT(cp.data_hora, '%Y-%m-%d %H:%i:00')
        ),
        finais AS (
            SELECT maquina_id, componente, minuto AS fim_minuto, media_valor AS valor_fim,
                   ROW_NUMBER() OVER (PARTITION BY maquina_id, componente ORDER BY minuto DESC) AS rn
            FROM por_minuto
        ),
        ultimos AS (
            SELECT maquina_id, componente, fim_minuto, valor_fim FROM finais WHERE rn = 1
        ),
        referencias AS (
            SELECT p.maquina_id, p.componente, p.minuto AS ref_minuto, p.media_valor AS valor_ref,
                   u.fim_minuto, u.valor_fim,
                   ROW_NUMBER() OVER (
                       PARTITION BY p.maquina_id, p.componente
                       ORDER BY ABS(TIMESTAMPDIFF(MINUTE, p.minuto, DATE_SUB(u.fim_minuto, INTERVAL 60 MINUTE))) ASC, p.minuto ASC
                   ) AS rn
            FROM por_minuto p
            JOIN ultimos u ON u.maquina_id = p.maquina_id AND u.componente = p.componente
            WHERE TIMESTAMPDIFF(MINUTE, p.minuto, u.fim_minuto) >= 20
        )
        SELECT maquina_id, componente,
               ROUND(valor_fim - valor_ref, 1) AS variacao_1h
        FROM referencias
        WHERE rn = 1`;
    return database.executar(instrucaoSql, [empresaId]);
}

module.exports = { listarMaquinas, ultimasMetricas, seriePorComponente, disponibilidadePorEmpresa, alertasRecentes, maximosHistoricos, serieCpu, limitesCpu, alertasCpu, previsoesPorEmpresa, serieMinutoPorMaquina, exposicaoRisco24h, exposicaoRisco24hEmpresa, variacao1hEmpresa };
