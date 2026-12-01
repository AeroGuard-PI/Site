const express = require('express');
const router = express.Router();
const auth = require('../middlewares/autorizacao');
const rede = require('../controllers/redeController');
const relatorio = require('../controllers/relatorioRedeController');
const autorizado = [auth.exigir, relatorio.exigirEmpresa];

router.get('/:empresaId', ...autorizado, rede.analiseRede);
router.post('/:empresaId/relatorios', ...autorizado, relatorio.gerar);
router.get('/:empresaId/relatorios/:id', ...autorizado, relatorio.consultar);
router.get('/:empresaId/relatorios/:id/pdf', ...autorizado, relatorio.baixar);

module.exports = router;
