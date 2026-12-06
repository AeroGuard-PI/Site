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
            WHERE ${filtros}
                AND c.nome IN ('CPU', 'Memória', 'Disco', 'Rede')
                AND (c.nome <> 'Rede' OR cp.unidade_medida = 'Mbps')
                AND cp.data_hora >= NOW() - INTERVAL 1 DAY
        ) ultimas
        WHERE posicao = 1
        ORDER BY nome, unidade`;
    return database.executar(instrucaoSql, parametros);
}

function seriePorComponente(empresaId, maquinaId, componente, dataInicial, limite) {
    var filtros = "m.fkEmpresa = ? AND c.nome = ? AND cp.data_hora >= ?";
    var parametros = [empresaId, componente, dataInicial];
    if (componente === "Memória") {
        filtros += " AND cp.tipo = 'Uso Memória' AND cp.unidade_medida = '%'";
    } else if (componente === "Disco") {
        filtros += " AND cp.tipo = 'Uso Disco' AND cp.unidade_medida = '%'";
    }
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
                AND (c.nome <> 'Rede' OR cp.unidade_medida = 'Mbps')
                AND cp.data_hora >= NOW() - INTERVAL 30 DAY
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
            pr.minutos_restantes, pr.estado, pr.diagnostico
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

function resumoDisco(empresaId, maquinaId) {
    var instrucaoSql = `
        SELECT tipo, descricao, valor, unidade, data_hora
        FROM (
            SELECT cp.tipo, cp.descricao, cp.valor, cp.unidade_medida AS unidade, cp.data_hora,
                ROW_NUMBER() OVER (PARTITION BY cp.tipo ORDER BY cp.data_hora DESC, cp.id DESC) AS posicao
            FROM captura cp
            JOIN maquina m ON m.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            WHERE m.fkEmpresa = ? AND m.id = ?
                AND c.nome = 'Disco'
                AND cp.tipo IN ('Disco Livre', 'Cache')
                AND cp.data_hora >= NOW() - INTERVAL 1 DAY
        ) ultimas
        WHERE posicao = 1
        ORDER BY tipo`;
    return database.executar(instrucaoSql, [empresaId, maquinaId]);
}

function taxaTransferenciaDisco(empresaId, maquinaId) {
    var instrucaoSql = `
        SELECT tipo, descricao, valor, unidade, data_hora
        FROM (
            SELECT cp.tipo, cp.descricao, cp.valor, cp.unidade_medida AS unidade, cp.data_hora,
                ROW_NUMBER() OVER (PARTITION BY cp.descricao ORDER BY cp.data_hora DESC, cp.id DESC) AS posicao
            FROM captura cp
            JOIN maquina m ON m.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            WHERE m.fkEmpresa = ? AND m.id = ?
                AND c.nome = 'Disco'
                AND cp.tipo = 'Taxa de transferência'
                AND cp.descricao IN ('Leitura', 'Escrita')
                AND cp.data_hora >= NOW() - INTERVAL 1 DAY
        ) ultimas
        WHERE posicao = 1
        ORDER BY descricao`;
    return database.executar(instrucaoSql, [empresaId, maquinaId]);
}

function serieDisco(empresaId, maquinaId, dataInicial, dataFinal) {
    var filtroFinal = "";
    var parametros = [empresaId, maquinaId, dataInicial];
    if (dataFinal) {
        filtroFinal = " AND cp.data_hora <= ?";
        parametros.push(dataFinal);
    }
    var instrucaoSql = `
        SELECT cp.valor, cp.data_hora
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        WHERE m.fkEmpresa = ? AND m.id = ? AND c.nome = 'Disco'
            AND cp.tipo = 'Uso Disco' AND cp.unidade_medida = '%' AND cp.data_hora >= ?${filtroFinal}
        ORDER BY cp.data_hora ASC, cp.id ASC`;
    return database.executar(instrucaoSql, parametros);
}

function pastasDisco(empresaId, maquinaId) {
    var instrucaoSql = `
        SELECT descricao, valor, unidade, data_hora
        FROM (
            SELECT cp.descricao, cp.valor, cp.unidade_medida AS unidade, cp.data_hora,
                ROW_NUMBER() OVER (PARTITION BY cp.descricao ORDER BY cp.data_hora DESC, cp.id DESC) AS posicao
            FROM captura cp
            JOIN maquina m ON m.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            WHERE m.fkEmpresa = ? AND m.id = ?
                AND c.nome = 'Disco'
                AND cp.tipo = 'Pasta'
                AND cp.data_hora >= NOW() - INTERVAL 1 DAY
        ) ultimas
        WHERE posicao = 1
        ORDER BY valor DESC, descricao ASC`;
    return database.executar(instrucaoSql, [empresaId, maquinaId]);
}

function alertasDisco(empresaId, maquinaId, dataInicial) {
    return database.executar(`SELECT data_hora, nivel_alerta, limite, valor, unidade
        FROM (
            SELECT ha.data_hora, d.nivel_alerta, d.limite, cp.valor,
                cp.unidade_medida AS unidade, ha.id,
                ROW_NUMBER() OVER (
                    PARTITION BY FLOOR(UNIX_TIMESTAMP(ha.data_hora) / 300)
                    ORDER BY ha.data_hora DESC, ha.id DESC
                ) AS posicao_intervalo
            FROM historico_alerta ha
            JOIN captura cp ON cp.id = ha.maquina_captura_id
            JOIN maquina m ON m.id = cp.maquina_id
            JOIN componentes c ON c.id = cp.componentes_id
            JOIN discretizacao d ON d.id = ha.discretizacao_id
            WHERE m.fkEmpresa = ? AND m.id = ? AND UPPER(c.nome) = 'DISCO'
                AND cp.tipo = 'Uso Disco' AND ha.data_hora >= ?
        ) intervalos_alerta
        WHERE posicao_intervalo = 1
        ORDER BY data_hora DESC, id DESC
        LIMIT 3`, [empresaId, maquinaId, dataInicial]);
}

function dadosAeroportoPorEmpresa(empresaId) {
    var instrucaoSql = `
        SELECT e.id, e.razao_social, e.codigoIATA, l.cidade, l.estado
        FROM empresa e
        LEFT JOIN localizacao l ON l.id = e.fkLocalizacao
        WHERE e.id = ?
        LIMIT 1`;
    return database.executar(instrucaoSql, [empresaId]);
}
module.exports = { listarMaquinas, ultimasMetricas, seriePorComponente, disponibilidadePorEmpresa, alertasRecentes, maximosHistoricos, serieCpu, limitesCpu, alertasCpu, previsoesPorEmpresa, serieMinutoPorMaquina, exposicaoRisco24hEmpresa, dadosAeroportoPorEmpresa, resumoDisco, taxaTransferenciaDisco, serieDisco, pastasDisco, alertasDisco };
