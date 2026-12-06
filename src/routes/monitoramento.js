var express = require("express");
var router = express.Router();
var monitoramentoController = require("../controllers/monitoramentoController");

router.get("/dashboard/:empresaId", monitoramentoController.dashboard);
router.get("/visao-geral/:empresaId", monitoramentoController.visaoGeral);
router.get("/cpu/:empresaId", monitoramentoController.analiseCpu);
router.get("/preditiva/:empresaId", monitoramentoController.preditiva);
router.get("/preditiva-contexto/:empresaId", monitoramentoController.contextoPreditiva);
router.post("/preditiva/slack", monitoramentoController.acionarSlackPreditiva);
router.get("/disco/:empresaId", monitoramentoController.analiseDisco);

module.exports = router;
