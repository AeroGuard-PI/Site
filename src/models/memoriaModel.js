var database = require("../database/config");

function consultaPares(empresaId, maquinaId, dataInicial, limite, ordem) {
    var filtros = ["m.fkEmpresa = ?", "processos.tipo = 'Quantidade de processos ativos'"];
    var parametros = [empresaId];

    if (maquinaId) {
        filtros.push("m.id = ?");
        parametros.push(maquinaId);
    }
    if (dataInicial) {
        filtros.push("processos.data_hora >= ?");
        parametros.push(dataInicial);
    }

    var sql = `
        SELECT processos.valor AS processos_ativos,
            uso.valor AS uso_memoria,
            processos.data_hora,
            m.id AS maquina_id,
            m.hostname
        FROM captura processos
        JOIN captura uso
            ON uso.maquina_id = processos.maquina_id
            AND uso.componentes_id = processos.componentes_id
            AND uso.configuracao_maquina_componentes_id = processos.configuracao_maquina_componentes_id
            AND uso.data_hora = processos.data_hora
            AND uso.tipo = 'Uso Memória'
        JOIN maquina m ON m.id = processos.maquina_id
        JOIN componentes c ON c.id = processos.componentes_id AND c.nome = 'Memória'
        JOIN configuracao_maquina cm
            ON cm.id = processos.configuracao_maquina_componentes_id
            AND cm.maquina_captura_id = m.id
            AND cm.componentes_id = c.id
        WHERE ${filtros.join(" AND ")}
        ORDER BY processos.data_hora ${ordem}, processos.id ${ordem}`;

    if (limite) sql += " LIMIT 1";
    return database.executar(sql, parametros);
}

function serieEficiencia(empresaId, maquinaId, dataInicial) {
    return consultaPares(empresaId, maquinaId, dataInicial, false, "ASC");
}

function capturaAtual(empresaId, maquinaId) {
    return consultaPares(empresaId, maquinaId, null, true, "DESC").then(function (pontos) {
        return pontos[0] || null;
    });
}

function usoMemoriaPeriodo(empresaId, maquinaId, dataInicial) {
    return database.executar(`
        SELECT cp.valor
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id AND c.nome = 'Memória'
        JOIN configuracao_maquina cm
            ON cm.id = cp.configuracao_maquina_componentes_id
            AND cm.maquina_captura_id = m.id
            AND cm.componentes_id = c.id
        WHERE m.fkEmpresa = ? AND m.id = ?
            AND cp.tipo = 'Uso Memória'
            AND cp.data_hora >= ?`,
    [empresaId, maquinaId, dataInicial]);
}

function versaoCaptura() {
    return database.executar("SELECT COALESCE(MAX(id), 0) AS versao FROM captura", []).then(function (linhas) {
        return Number(linhas[0] && linhas[0].versao) || 0;
    });
}

function mudancasDesde(empresaId, maquinaId, versaoAnterior) {
    return database.executar(`
        SELECT m.id AS maquina_id,
            (SELECT COALESCE(MAX(id), 0) FROM captura) AS versao_atual,
            EXISTS (
                SELECT 1
                FROM captura cp
                JOIN componentes c ON c.id = cp.componentes_id AND c.nome = 'Memória'
                JOIN configuracao_maquina cm
                    ON cm.id = cp.configuracao_maquina_componentes_id
                    AND cm.maquina_captura_id = m.id
                    AND cm.componentes_id = c.id
                WHERE cp.id > ?
                    AND cp.maquina_id = m.id
                    AND cp.tipo IN ('Uso Memória', 'Quantidade de processos ativos', 'Memória RAM total')
            ) AS houve_alteracao
        FROM maquina m
        WHERE m.id = ? AND m.fkEmpresa = ?`,
    [versaoAnterior, maquinaId, empresaId]).then(function (linhas) {
        if (!linhas.length) return { maquinaDisponivel: false, versaoCaptura: null, houveAlteracao: false };
        return {
            maquinaDisponivel: true,
            versaoCaptura: Number(linhas[0].versao_atual) || 0,
            houveAlteracao: Boolean(Number(linhas[0].houve_alteracao))
        };
    });
}

function ramTotal(empresaId, maquinaId, dataReferencia) {
    var filtroReferencia = dataReferencia ? " AND cp.data_hora <= ?" : "";
    var parametros = [empresaId, maquinaId];
    if (dataReferencia) parametros.push(dataReferencia);
    return database.executar(`
        SELECT cp.valor, cp.unidade_medida AS unidade, cp.data_hora
        FROM captura cp
        JOIN maquina m ON m.id = cp.maquina_id
        JOIN componentes c ON c.id = cp.componentes_id AND c.nome = 'Memória'
        JOIN configuracao_maquina cm
            ON cm.id = cp.configuracao_maquina_componentes_id
            AND cm.maquina_captura_id = m.id
            AND cm.componentes_id = c.id
        WHERE m.fkEmpresa = ? AND m.id = ?
            AND cp.tipo = 'Memória RAM total'
            ${filtroReferencia}
        ORDER BY cp.data_hora DESC, cp.id DESC
        LIMIT 1`, parametros).then(function (linhas) {
        return linhas[0] || null;
    });
}

function limitesMemoria(empresaId, maquinaId) {
    return database.executar(`
        SELECT cm.id AS configuracao_id, d.nivel_alerta, d.limite
        FROM discretizacao d
        JOIN configuracao_maquina cm ON cm.id = d.config_maquina_id
        JOIN maquina m ON m.id = cm.maquina_captura_id
        JOIN componentes c ON c.id = cm.componentes_id
        WHERE m.fkEmpresa = ? AND m.id = ?
            AND d.empresa_id = m.fkEmpresa
            AND cm.disponibilidade = 1
            AND c.nome = 'Memória'
            AND d.nivel_alerta IN ('ALERTA', 'CRÍTICO')
        ORDER BY cm.id DESC, d.id DESC`, [empresaId, maquinaId]).then(function (linhas) {
        if (!linhas.length) return { alerta: null, critico: null, versao: "" };
        var configuracaoId = linhas[0].configuracao_id;
        var limites = { alerta: null, critico: null };
        linhas.filter(function (linha) { return linha.configuracao_id === configuracaoId; }).forEach(function (linha) {
            if (linha.nivel_alerta === 'ALERTA') limites.alerta = Number(linha.limite);
            if (linha.nivel_alerta === 'CRÍTICO') limites.critico = Number(linha.limite);
        });
        limites.versao = `${configuracaoId}|${limites.alerta == null ? "" : limites.alerta}|${limites.critico == null ? "" : limites.critico}`;
        return limites;
    });
}

module.exports = { serieEficiencia, capturaAtual, usoMemoriaPeriodo, versaoCaptura, mudancasDesde, ramTotal, limitesMemoria };
