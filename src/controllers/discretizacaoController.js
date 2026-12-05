var model = require("../models/discretizacaoModel");

function idOk(valor) {
    return Number.isInteger(Number(valor)) && Number(valor) > 0;
}

function erro(res, e) {
    if (e && e.codigo === "ASSOCIACAO_NAO_ENCONTRADA") {
        return res.status(404).json({ mensagem: "Configuração ou componente não encontrado para esta empresa." });
    }
    console.error(e);
    return res.status(500).json({ mensagem: "Não foi possível concluir a operação." });
}

function limitesValidos(req) {
    var alerta = Number(req.body.limiteAlerta);
    var critico = Number(req.body.limiteCritico);

    if (!Number.isInteger(alerta) || !Number.isInteger(critico)) {
        return null;
    }
    if (alerta < 0 || critico > 100 || alerta >= critico) {
        return null;
    }
    return { alerta: alerta, critico: critico };
}

function listarPorMaquina(req, res) {
    if (!idOk(req.params.idMaquina) || !idOk(req.params.empresaId)) {
        return res.status(400).json({ mensagem: "Identificador inválido." });
    }
    model.listarPorMaquina(Number(req.params.idMaquina), Number(req.params.empresaId))
        .then(function (resultado) { res.json(resultado); })
        .catch(function (e) { erro(res, e); });
}

function salvar(req, res) {
    var configId = req.params.configMaquinaId;
    if (!configId) {
        configId = req.body.configMaquinaId;
    }

    var cfg = Number(configId);
    var emp = Number(req.body.empresaId);
    var limites = limitesValidos(req);

    if (!idOk(cfg) || !idOk(emp)) {
        return res.status(400).json({ mensagem: "Identificador inválido." });
    }
    if (!limites) {
        return res.status(400).json({ mensagem: "Informe limites inteiros de 0 a 100, com ALERTA menor que CRÍTICO." });
    }

    model.salvar(cfg, emp, limites.alerta, limites.critico)
        .then(function () { res.status(200).json({ mensagem: "Limites salvos." }); })
        .catch(function (e) { erro(res, e); });
}

function resetar(req, res) {
    var cfg = Number(req.params.configMaquinaId);
    var emp = Number(req.body.empresaId);

    if (!idOk(cfg) || !idOk(emp)) {
        return res.status(400).json({ mensagem: "Identificador inválido." });
    }

    model.salvar(cfg, emp, 80, 90)
        .then(function () { res.json({ mensagem: "Limites restaurados para 80% e 90%." }); })
        .catch(function (e) { erro(res, e); });
}

module.exports = {
    listarPorMaquina: listarPorMaquina,
    cadastrar: salvar,
    editar: salvar,
    resetar: resetar
};
