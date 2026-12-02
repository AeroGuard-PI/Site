var express=require('express'),router=express.Router(),auth=require('../middlewares/autorizacao'),controller=require('../controllers/relatorioController');
router.get('/cpu/:maquinaId',auth.exigir,auth.exigirMaquina,controller.cpu);
router.post('/cpu/:maquinaId/slack',auth.exigir,auth.exigirMaquina,controller.cpuSlack);
router.post('/cpu/:maquinaId',auth.exigir,auth.exigirMaquina,controller.cpu);
router.get('/preditiva/:maquinaId',auth.exigir,auth.exigirMaquina,controller.preditiva);
router.post('/preditiva/:maquinaId/slack',auth.exigir,auth.exigirMaquina,controller.preditivaSlack);
router.post('/preditiva/:maquinaId',auth.exigir,auth.exigirMaquina,controller.preditiva);
module.exports=router;
