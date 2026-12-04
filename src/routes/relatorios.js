var express=require('express'),router=express.Router(),auth=require('../middlewares/autorizacao'),controller=require('../controllers/relatorioController');
router.get('/cpu/:maquinaId',auth.exigir,auth.exigirMaquina,controller.cpu);
router.post('/cpu/:maquinaId/slack',auth.exigir,auth.exigirMaquina,controller.cpuSlack);
router.post('/cpu/:maquinaId',auth.exigir,auth.exigirMaquina,controller.cpu);
router.post('/disco/:maquinaId',auth.exigir,auth.exigirMaquina,controller.disco);
router.post('/disco/:maquinaId/slack',auth.exigir,auth.exigirMaquina,controller.discoSlack);
module.exports=router;
