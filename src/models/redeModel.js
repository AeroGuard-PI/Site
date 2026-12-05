const database = require('../database/config');
const monitoramento = require('./monitoramentoModel');

function consultar(sql, parametros = []) {
    return database.executarTransacao(async executar => {
        await executar("SET time_zone = '+00:00'");
        return executar(sql, parametros.map(p => p instanceof Date ? p.toISOString().slice(0, 23).replace('T', ' ') : p));
    });
}

function empresaRede(empresaId) {
    return consultar("SELECT id, razao_social AS nome FROM empresa WHERE id = ?", [empresaId]);
}

function possuiDetalhesRede(empresaId) {
    return consultar(`SELECT 1 FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id AND c.nome = 'Rede'
        WHERE m.fkEmpresa = ? AND cp.tipo LIKE 'Coletado - %' AND cp.unidade_medida = 'epoch_ms'
        LIMIT 1`, [empresaId]).then(linhas => linhas.length > 0);
}

function configuracoesRede(empresaId) {
    return consultar(`
        SELECT maquina_id, disponibilidade FROM (
            SELECT cm.maquina_captura_id AS maquina_id, cm.disponibilidade,
                ROW_NUMBER() OVER (PARTITION BY cm.maquina_captura_id ORDER BY cm.data_hora DESC, cm.id DESC) AS posicao
            FROM configuracao_maquina cm
            JOIN maquina m ON m.id = cm.maquina_captura_id
            JOIN componentes c ON c.id = cm.componentes_id
            WHERE m.fkEmpresa = ? AND c.nome = 'Rede'
        ) configuracoes WHERE posicao = 1`, [empresaId]);
}

function interfacesRede(empresaId, ampliada) {
    const basica = `
        SELECT m.id AS maquinaId, m.hostname,
            CASE WHEN cp.tipo LIKE 'Download - %' THEN SUBSTRING(cp.tipo, 12)
                ELSE SUBSTRING(cp.tipo, 10) END COLLATE utf8mb4_0900_as_cs AS interface,
            MAX(cp.data_hora) AS coletadoEm, NULL AS recebidoEm,
            NULL AS estado, 'BASICA' AS fonte
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        WHERE m.fkEmpresa = ? AND c.nome = 'Rede' AND cp.unidade_medida = 'Mbps'
            AND (cp.tipo LIKE 'Download - %' OR cp.tipo LIKE 'Upload - %')
        GROUP BY m.id, m.hostname, interface`;
    const parametros = [empresaId];
    let observacoes = basica;
    if (ampliada) {
        observacoes += ` UNION ALL
            SELECT atuais.maquinaId, atuais.hostname, atuais.interface, atuais.coletadoEm,
                NULL AS recebidoEm, estado.descricao AS estado, 'AMPLIADA' AS fonte
            FROM (
                SELECT m.id AS maquinaId, m.hostname,
                    SUBSTRING(cp.tipo, 12) COLLATE utf8mb4_0900_as_cs AS interface,
                    FROM_UNIXTIME(CAST(cp.valor AS DECIMAL(20,0)) / 1000) AS coletadoEm, cp.data_hora,
                    cp.configuracao_maquina_maquina_id AS configuracaoId,
                    ROW_NUMBER() OVER (PARTITION BY cp.maquina_id, cp.tipo COLLATE utf8mb4_0900_as_cs
                        ORDER BY cp.valor DESC, cp.id DESC) AS p
                FROM captura cp JOIN maquina m ON m.id = cp.maquina_id
                JOIN configuracao_maquina cm ON cm.id = cp.configuracao_maquina_maquina_id
                    AND cm.id = cp.configuracao_maquina_componentes_id AND cm.maquina_captura_id = m.id
                    AND cm.componentes_id = cp.componentes_id
                JOIN componentes c ON c.id = cm.componentes_id AND c.nome = 'Rede'
                WHERE m.fkEmpresa = ? AND cp.tipo LIKE 'Coletado - %' AND cp.unidade_medida = 'epoch_ms'
            ) atuais
            LEFT JOIN captura estado ON estado.maquina_id = atuais.maquinaId
                AND estado.configuracao_maquina_maquina_id = atuais.configuracaoId
                AND estado.configuracao_maquina_componentes_id = atuais.configuracaoId
                AND estado.data_hora = atuais.data_hora AND estado.unidade_medida = 'estado'
                AND estado.tipo COLLATE utf8mb4_0900_as_cs = CONCAT('Estado - ', atuais.interface)
            WHERE atuais.p = 1`;
        parametros.push(empresaId);
    }
    return consultar(`SELECT maquinaId, hostname, interface, DATE_FORMAT(coletadoEm, '%Y-%m-%dT%H:%i:%s.%fZ') AS coletadoEm, DATE_FORMAT(recebidoEm, '%Y-%m-%dT%H:%i:%s.%fZ') AS recebidoEm, estado, fonte FROM (
        SELECT observacoes.*, ROW_NUMBER() OVER (
            PARTITION BY maquinaId, interface ORDER BY ROUND(UNIX_TIMESTAMP(coletadoEm)) DESC, fonte ASC
        ) AS posicao FROM (${observacoes}) observacoes
        ) interfaces WHERE posicao = 1 ORDER BY hostname, maquinaId, interface`, parametros);
}

function serieRede(empresaId, maquinaId, interfaceNome, inicio, fim, ampliada) {
    if (ampliada) {
        const tipos = ['Coletado - ', 'Inicio - ', 'Duracao - ', 'RX bytes - ', 'TX bytes - ',
            'RX erros - ', 'TX erros - ', 'RX drops - ', 'Estado - '].map(tipo => tipo + interfaceNome);
        return consultar(`
            SELECT DATE_FORMAT(FROM_UNIXTIME(CAST(MAX(CASE WHEN cp.tipo LIKE 'Inicio - %'
                    AND cp.unidade_medida = 'epoch_ms' THEN cp.valor END) AS DECIMAL(20,0)) / 1000), '%Y-%m-%dT%H:%i:%s.%fZ') AS inicio_em,
                DATE_FORMAT(FROM_UNIXTIME(CAST(MAX(CASE WHEN cp.tipo LIKE 'Coletado - %'
                    AND cp.unidade_medida = 'epoch_ms' THEN cp.valor END) AS DECIMAL(20,0)) / 1000), '%Y-%m-%dT%H:%i:%s.%fZ') AS coletado_em,
                NULL AS recebido_em,
                MAX(CASE WHEN cp.tipo LIKE 'Duracao - %' AND cp.unidade_medida = 'ns' THEN cp.valor END) AS duracao_ns,
                MAX(CASE WHEN cp.tipo LIKE 'RX bytes - %' AND cp.unidade_medida = 'bytes' THEN cp.valor END) AS delta_rx_bytes,
                MAX(CASE WHEN cp.tipo LIKE 'TX bytes - %' AND cp.unidade_medida = 'bytes' THEN cp.valor END) AS delta_tx_bytes,
                MAX(CASE WHEN cp.tipo LIKE 'RX erros - %' AND cp.unidade_medida = 'eventos' THEN cp.valor END) AS delta_rx_erros,
                MAX(CASE WHEN cp.tipo LIKE 'TX erros - %' AND cp.unidade_medida = 'eventos' THEN cp.valor END) AS delta_tx_erros,
                MAX(CASE WHEN cp.tipo LIKE 'RX drops - %' AND cp.unidade_medida = 'eventos' THEN cp.valor END) AS delta_rx_descartes,
                MAX(CASE WHEN cp.tipo LIKE 'Estado - %' AND cp.unidade_medida = 'estado' THEN cp.descricao END) AS estado_operacional,
                CASE WHEN COUNT(*) <> COUNT(DISTINCT cp.tipo) THEN 'LEITURAS_DUPLICADAS'
                    ELSE MAX(CASE WHEN cp.tipo LIKE 'Coletado - %' THEN cp.descricao END) END AS motivo_intervalo
            FROM captura cp JOIN maquina m ON m.id = cp.maquina_id
            JOIN configuracao_maquina cm ON cm.id = cp.configuracao_maquina_maquina_id
                AND cm.id = cp.configuracao_maquina_componentes_id AND cm.maquina_captura_id = m.id
                AND cm.componentes_id = cp.componentes_id
            JOIN componentes c ON c.id = cm.componentes_id AND c.nome = 'Rede'
            WHERE m.fkEmpresa = ? AND m.id = ? AND cp.tipo COLLATE utf8mb4_0900_as_cs IN (?, ?, ?, ?, ?, ?, ?, ?, ?)
                AND cp.data_hora >= ? AND cp.data_hora < ?
            GROUP BY cp.configuracao_maquina_maquina_id, cp.data_hora
            HAVING MAX(CASE WHEN cp.tipo LIKE 'Coletado - %' AND cp.unidade_medida = 'epoch_ms' THEN cp.valor END) >= ?
                AND MAX(CASE WHEN cp.tipo LIKE 'Coletado - %' AND cp.unidade_medida = 'epoch_ms' THEN cp.valor END) < ?
            ORDER BY coletado_em, MIN(cp.id) LIMIT 200001`,
        [empresaId, maquinaId, ...tipos, new Date(+new Date(inicio) - 1000), new Date(+new Date(fim) + 1000),
            +new Date(inicio), +new Date(fim)]);
    }
    return consultar(`
        SELECT cp.tipo, cp.valor, DATE_FORMAT(cp.data_hora, '%Y-%m-%dT%H:%i:%s.%fZ') AS data_hora
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id
        WHERE m.fkEmpresa = ? AND m.id = ? AND c.nome = 'Rede' AND cp.unidade_medida = 'Mbps'
            AND cp.tipo COLLATE utf8mb4_0900_as_cs IN (?, ?) AND cp.data_hora >= ? AND cp.data_hora < ?
        ORDER BY cp.data_hora, cp.id LIMIT 400001`,
    [empresaId, maquinaId, 'Download - ' + interfaceNome, 'Upload - ' + interfaceNome, inicio, fim]);
}

function pacotesRede(empresaId, maquinaId, interfaceNome, inicio, fim) {
    return consultar(`SELECT cp.tipo, cp.valor, DATE_FORMAT(cp.data_hora, '%Y-%m-%dT%H:%i:%s.%fZ') AS data_hora
        FROM captura cp JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id AND c.nome = 'Rede'
        WHERE m.fkEmpresa = ? AND m.id = ? AND cp.unidade_medida = 'pps'
            AND cp.tipo COLLATE utf8mb4_0900_as_cs IN (?, ?)
            AND cp.data_hora >= ? AND cp.data_hora < ?
        ORDER BY cp.data_hora, cp.id LIMIT 250001`,
    [empresaId, maquinaId, 'RX pps - ' + interfaceNome, 'TX pps - ' + interfaceNome, inicio, fim]);
}

function tcpRede(empresaId, maquinaId, inicio, fim) {
    return consultar(`WITH leituras AS (
        SELECT cp.tipo, cp.valor, cp.data_hora,
            ROW_NUMBER() OVER (PARTITION BY cp.tipo ORDER BY cp.data_hora DESC, cp.id DESC) AS recente,
            ROW_NUMBER() OVER (PARTITION BY cp.tipo ORDER BY cp.valor DESC, cp.data_hora, cp.id) AS maior
        FROM captura cp JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id AND c.nome = 'Rede'
        WHERE m.fkEmpresa = ? AND m.id = ? AND cp.data_hora >= ? AND cp.data_hora < ? AND cp.valor >= 0
            AND ((cp.tipo IN ('TCP ESTABLISHED', 'TCP SYN-RECV') AND cp.unidade_medida = 'conexoes')
                OR (cp.tipo IN ('TCP ListenDrops', 'TCP ListenOverflows', 'TCP SyncookiesSent') AND cp.unidade_medida = 'eventos'))
        ) SELECT tipo, MAX(CASE WHEN recente = 1 THEN valor END) AS atual,
            DATE_FORMAT(MAX(CASE WHEN recente = 1 THEN data_hora END), '%Y-%m-%dT%H:%i:%s.%fZ') AS atualizadoEm,
            MAX(valor) AS pico, DATE_FORMAT(MAX(CASE WHEN maior = 1 THEN data_hora END), '%Y-%m-%dT%H:%i:%s.%fZ') AS picoEm,
            SUM(valor) AS total, SUM(valor > 0) AS ocorrencias,
            DATE_FORMAT(MAX(CASE WHEN valor > 0 THEN data_hora END), '%Y-%m-%dT%H:%i:%s.%fZ') AS ultimaOcorrenciaEm
        FROM leituras GROUP BY tipo`, [empresaId, maquinaId, inicio, fim]);
}

function ocorrenciasTcp(empresaId, maquinaId, inicio, fim) {
    return consultar(`SELECT cp.tipo, cp.valor, DATE_FORMAT(cp.data_hora, '%Y-%m-%dT%H:%i:%s.%fZ') AS data_hora
        FROM captura cp JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id AND c.nome = 'Rede'
        WHERE m.fkEmpresa = ? AND m.id = ? AND cp.data_hora >= ? AND cp.data_hora < ?
            AND cp.tipo IN ('TCP ListenDrops', 'TCP ListenOverflows', 'TCP SyncookiesSent')
            AND cp.unidade_medida = 'eventos' AND cp.valor > 0
        ORDER BY cp.data_hora DESC, cp.id DESC LIMIT 100`, [empresaId, maquinaId, inicio, fim]);
}

module.exports = { listarMaquinas: monitoramento.listarMaquinas, empresaRede, possuiDetalhesRede, configuracoesRede, interfacesRede, serieRede, pacotesRede, tcpRede, ocorrenciasTcp };
