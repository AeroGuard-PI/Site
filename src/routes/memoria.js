var express = require("express");
var router = express.Router();
var memoriaController = require("../controllers/memoriaController");
var auth = require("../middlewares/autorizacao");
var relatorioController = require("../controllers/memoriaRelatorioController");

router.get("/eficiencia/:empresaId", memoriaController.eficiencia);
router.post("/relatorio/:maquinaId/slack", auth.exigir, auth.exigirMaquina, relatorioController.slack);
router.post("/relatorio/:maquinaId", auth.exigir, auth.exigirMaquina, relatorioController.pdf);

module.exports = router;
