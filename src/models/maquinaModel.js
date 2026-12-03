var database = require("../database/config");
var discretizacaoModel = require("./discretizacaoModel");

function listarComponentes() {
    return database.executar("SELECT id, nome FROM componentes ORDER BY nome", []);
}

function listarPorEmpresa(empresaId) {
    var instrucaoSql = `
        SELECT m.id, m.hostname, m.so, m.macAddress,
            GROUP_CONCAT(DISTINCT CASE WHEN cm.disponibilidade = 1 THEN c.nome END ORDER BY c.nome SEPARATOR ', ') AS componentes,
            COALESCE(MAX(cm.disponibilidade), 0) AS disponibilidade,
            EXISTS (SELECT 1 FROM captura cp WHERE cp.maquina_id = m.id) AS temCaptura
        FROM maquina m
        LEFT JOIN configuracao_maquina cm ON cm.maquina_captura_id = m.id
        LEFT JOIN componentes c ON c.id = cm.componentes_id
        WHERE m.fkEmpresa = ?
        GROUP BY m.id, m.hostname, m.so, m.macAddress
        ORDER BY m.hostname, m.id`;
    return database.executar(instrucaoSql, [empresaId]);
}

function buscarPorId(idMaquina, empresaId) {
    var instrucaoSql = `
        SELECT m.id, m.hostname, m.so, m.macAddress, cm.id AS configuracaoId,
            cm.componentes_id AS componenteId, cm.disponibilidade, c.nome AS componente
        FROM maquina m
        LEFT JOIN configuracao_maquina cm ON cm.maquina_captura_id = m.id
        LEFT JOIN componentes c ON c.id = cm.componentes_id
        WHERE m.id = ? AND m.fkEmpresa = ?
        ORDER BY c.nome`;
    return database.executar(instrucaoSql, [idMaquina, empresaId]);
}

function cadastrar(hostname, so, macAddress, empresaId, componentesIds) {
    return database.executarTransacao(async function (executar) {
        var componentes = await executar("SELECT id FROM componentes WHERE id IN (?)", [componentesIds]);
        if (componentes.length !== componentesIds.length) {
            throw { codigo: "COMPONENTE_INVALIDO" };
        }

        var duplicada = await executar(
            "SELECT id FROM maquina WHERE fkEmpresa = ? AND LOWER(macAddress) = LOWER(?) LIMIT 1",
            [empresaId, macAddress]
        );
        if (duplicada.length) {
            throw { codigo: "MAC_DUPLICADO" };
        }

        var maquina = await executar(
            "INSERT INTO maquina (hostname, so, macAddress, fkEmpresa) VALUES (?, ?, ?, ?)",
            [hostname, so, macAddress, empresaId]
        );

        for (var i = 0; i < componentesIds.length; i++) {
            var config = await executar(
                "INSERT INTO configuracao_maquina (disponibilidade, maquina_captura_id, componentes_id) VALUES (?, ?, ?)",
                [1, maquina.insertId, componentesIds[i]]
            );
            await discretizacaoModel.garantirPadrao(executar, empresaId, config.insertId);
        }

        return { id: maquina.insertId };
    });
}

function editar(idMaquina, hostname, so, macAddress, empresaId, componentesIds) {
    return database.executarTransacao(async function (executar) {
        var componentes = await executar("SELECT id FROM componentes WHERE id IN (?)", [componentesIds]);
        if (componentes.length !== componentesIds.length) {
            throw { codigo: "COMPONENTE_INVALIDO" };
        }

        var maquinas = await executar(
            "SELECT id FROM maquina WHERE id = ? AND fkEmpresa = ? FOR UPDATE",
            [idMaquina, empresaId]
        );
        if (!maquinas.length) {
            throw { codigo: "NAO_ENCONTRADA" };
        }

        var duplicada = await executar(
            "SELECT id FROM maquina WHERE fkEmpresa = ? AND LOWER(macAddress) = LOWER(?) AND id <> ? LIMIT 1",
            [empresaId, macAddress, idMaquina]
        );
        if (duplicada.length) {
            throw { codigo: "MAC_DUPLICADO" };
        }

        var configuracoes = await executar(
            "SELECT id, componentes_id FROM configuracao_maquina WHERE maquina_captura_id = ? FOR UPDATE",
            [idMaquina]
        );
        var idsSelecionados = new Set(componentesIds.map(Number));
        var existentes = new Set();

        for (var i = 0; i < configuracoes.length; i++) {
            var configuracao = configuracoes[i];
            existentes.add(configuracao.componentes_id);

            if (idsSelecionados.has(configuracao.componentes_id)) {
                await executar(
                    "UPDATE configuracao_maquina SET disponibilidade = 1 WHERE id = ?",
                    [configuracao.id]
                );
                await discretizacaoModel.garantirPadrao(executar, empresaId, configuracao.id);
            } else {
                await executar(
                    "UPDATE configuracao_maquina SET disponibilidade = 0 WHERE id = ?",
                    [configuracao.id]
                );
            }
        }

        for (var j = 0; j < componentesIds.length; j++) {
            if (!existentes.has(componentesIds[j])) {
                var novaConfig = await executar(
                    "INSERT INTO configuracao_maquina (disponibilidade, maquina_captura_id, componentes_id) VALUES (?, ?, ?)",
                    [1, idMaquina, componentesIds[j]]
                );
                await discretizacaoModel.garantirPadrao(executar, empresaId, novaConfig.insertId);
            }
        }

        await executar(
            "UPDATE maquina SET hostname = ?, so = ?, macAddress = ? WHERE id = ? AND fkEmpresa = ?",
            [hostname, so, macAddress, idMaquina, empresaId]
        );
    });
}

function deletar(idMaquina, empresaId) {
    return database.executarTransacao(async function (executar) {
        var maquinas = await executar(
            "SELECT id FROM maquina WHERE id = ? AND fkEmpresa = ? FOR UPDATE",
            [idMaquina, empresaId]
        );
        if (!maquinas.length) {
            throw { codigo: "NAO_ENCONTRADA" };
        }

        var historico = await executar(
            `SELECT id FROM captura WHERE maquina_id = ?
             UNION
             SELECT cp.id FROM captura cp
             JOIN configuracao_maquina cm ON cm.id = cp.configuracao_maquina_maquina_id
                OR cm.id = cp.configuracao_maquina_componentes_id
             WHERE cm.maquina_captura_id = ? LIMIT 1`,
            [idMaquina, idMaquina]
        );

        if (historico.length) {
            await executar(
                "UPDATE configuracao_maquina SET disponibilidade = 0 WHERE maquina_captura_id = ?",
                [idMaquina]
            );
            return { modo: "desativada" };
        }

        await executar(
            `DELETE d FROM discretizacao d
             JOIN configuracao_maquina cm ON cm.id = d.config_maquina_id
             WHERE cm.maquina_captura_id = ?`,
            [idMaquina]
        );
        await executar("DELETE FROM configuracao_maquina WHERE maquina_captura_id = ?", [idMaquina]);
        await executar("DELETE FROM previsao_recurso WHERE maquina_id = ?", [idMaquina]);
        await executar("DELETE FROM maquina WHERE id = ? AND fkEmpresa = ?", [idMaquina, empresaId]);
        return { modo: "excluida" };
    });
}

module.exports = { listarComponentes, listarPorEmpresa, buscarPorId, cadastrar, editar, deletar };
