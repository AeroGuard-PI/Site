var db = require("../database/config");

async function validarAssociacao(executar, configMaquinaId, empresaId) {
    var sql = `
        SELECT cm.id
        FROM configuracao_maquina cm
        JOIN maquina m ON m.id = cm.maquina_captura_id
        JOIN componentes c ON c.id = cm.componentes_id
        WHERE cm.id = ?
          AND m.fkEmpresa = ?
          AND cm.disponibilidade = 1
          AND UPPER(c.nome) IN ('CPU', 'MEMÓRIA', 'DISCO', 'REDE')
        FOR UPDATE`;
    var rows = await executar(sql, [configMaquinaId, empresaId]);
    if (!rows.length) {
        throw { codigo: "ASSOCIACAO_NAO_ENCONTRADA" };
    }
}

function listarPorMaquina(idMaquina, empresaId) {
    var sql = `
        SELECT cm.id AS configMaquinaId,
               c.nome AS componente,
               MAX(CASE WHEN d.nivel_alerta = 'ALERTA' THEN d.limite END) AS limiteAlerta,
               MAX(CASE WHEN d.nivel_alerta = 'CRÍTICO' THEN d.limite END) AS limiteCritico,
               COUNT(d.id) AS totalLimites
        FROM configuracao_maquina cm
        JOIN maquina m ON m.id = cm.maquina_captura_id
        JOIN componentes c ON c.id = cm.componentes_id
        LEFT JOIN discretizacao d ON d.config_maquina_id = cm.id AND d.empresa_id = m.fkEmpresa
        WHERE m.id = ?
          AND m.fkEmpresa = ?
          AND cm.disponibilidade = 1
          AND UPPER(c.nome) IN ('CPU', 'MEMÓRIA', 'DISCO', 'REDE')
        GROUP BY cm.id, c.nome
        ORDER BY FIELD(UPPER(c.nome), 'CPU', 'MEMÓRIA', 'DISCO', 'REDE')`;

    return db.executar(sql, [idMaquina, empresaId]).then(function (rows) {
        var lista = [];
        for (var i = 0; i < rows.length; i++) {
            var item = rows[i];
            var configurado = Number(item.totalLimites) === 2;
            var alerta = null;
            var critico = null;

            if (configurado) {
                alerta = Number(item.limiteAlerta);
                critico = Number(item.limiteCritico);
            }

            lista.push({
                configMaquinaId: item.configMaquinaId,
                componente: item.componente,
                configurado: configurado,
                limiteAlerta: alerta,
                limiteCritico: critico
            });
        }
        return lista;
    });
}

function salvar(configMaquinaId, empresaId, limiteAlerta, limiteCritico) {
    return db.executarTransacao(async function (executar) {
        await validarAssociacao(executar, configMaquinaId, empresaId);

        var rows = await executar(
            "SELECT id, nivel_alerta FROM discretizacao WHERE config_maquina_id = ? AND empresa_id = ? FOR UPDATE",
            [configMaquinaId, empresaId]
        );

        var alertaId = null;
        var criticoId = null;
        for (var i = 0; i < rows.length; i++) {
            if (rows[i].nivel_alerta === "ALERTA") {
                alertaId = rows[i].id;
            }
            if (rows[i].nivel_alerta === "CRÍTICO") {
                criticoId = rows[i].id;
            }
        }

        if (alertaId) {
            await executar(
                "UPDATE discretizacao SET limite = ? WHERE id = ? AND empresa_id = ?",
                [limiteAlerta, alertaId, empresaId]
            );
        } else {
            await executar(
                "INSERT INTO discretizacao (empresa_id, config_maquina_id, limite, nivel_alerta) VALUES (?, ?, ?, 'ALERTA')",
                [empresaId, configMaquinaId, limiteAlerta]
            );
        }

        if (criticoId) {
            await executar(
                "UPDATE discretizacao SET limite = ? WHERE id = ? AND empresa_id = ?",
                [limiteCritico, criticoId, empresaId]
            );
        } else {
            await executar(
                "INSERT INTO discretizacao (empresa_id, config_maquina_id, limite, nivel_alerta) VALUES (?, ?, ?, 'CRÍTICO')",
                [empresaId, configMaquinaId, limiteCritico]
            );
        }
    });
}

async function garantirPadrao(executar, empresaId, configMaquinaId) {
    var existentes = await executar(
        "SELECT nivel_alerta FROM discretizacao WHERE config_maquina_id = ? AND empresa_id = ?",
        [configMaquinaId, empresaId]
    );
    var temAlerta = false;
    var temCritico = false;

    for (var i = 0; i < existentes.length; i++) {
        if (existentes[i].nivel_alerta === "ALERTA") {
            temAlerta = true;
        }
        if (existentes[i].nivel_alerta === "CRÍTICO") {
            temCritico = true;
        }
    }

    if (!temAlerta) {
        await executar(
            "INSERT INTO discretizacao (empresa_id, config_maquina_id, limite, nivel_alerta) VALUES (?, ?, 80, 'ALERTA')",
            [empresaId, configMaquinaId]
        );
    }
    if (!temCritico) {
        await executar(
            "INSERT INTO discretizacao (empresa_id, config_maquina_id, limite, nivel_alerta) VALUES (?, ?, 90, 'CRÍTICO')",
            [empresaId, configMaquinaId]
        );
    }
}

module.exports = {
    listarPorMaquina: listarPorMaquina,
    salvar: salvar,
    garantirPadrao: garantirPadrao
};
