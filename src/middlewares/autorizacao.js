var crypto=require('crypto');
var maquinaModel=require('../models/maquinaModel');
var NOME='aeroguard_session';
function segredo(){if(!process.env.SESSION_SECRET)throw new Error('SESSION_SECRET não configurado');return process.env.SESSION_SECRET;}
function assinar(d){var json=Buffer.from(JSON.stringify(d)).toString('base64url');return json+'.'+crypto.createHmac('sha256',segredo()).update(json).digest('base64url');}
function ler(req){var c=(req.headers.cookie||'').split(';').map(function(x){return x.trim()}).find(function(x){return x.indexOf(NOME+'=')===0});if(!c)return null;var p=c.slice(NOME.length+1).split('.');if(p.length!==2||!/^[A-Za-z0-9_-]+$/.test(p[0])||!/^[A-Za-z0-9_-]+$/.test(p[1]))return null;var recebida=Buffer.from(p[1]),esperada=Buffer.from(crypto.createHmac('sha256',segredo()).update(p[0]).digest('base64url'));if(recebida.length!==esperada.length||!crypto.timingSafeEqual(recebida,esperada))return null;try{var d=JSON.parse(Buffer.from(p[0],'base64url'));return d.exp>Date.now()?d:null}catch(_){return null}}
function flags(req,max){return '; HttpOnly; SameSite=Lax; Path=/; Max-Age='+max+((req&&req.secure)?'; Secure':'');}
function iniciar(res,u,req){res.set('Set-Cookie',NOME+'='+assinar({id:u.id,empresaId:u.empresaId,exp:Date.now()+28800000})+flags(req,28800));}
function encerrar(res,req){res.set('Set-Cookie',NOME+'='+flags(req,0));}
function exigir(req,res,next){var s=ler(req);if(!s)return res.status(401).json({mensagem:'Autenticação necessária.'});req.usuarioAutenticado=s;next();}
function exigirMaquina(req,res,next){var id=Number(req.params.maquinaId||req.query.maquinaId);if(!Number.isInteger(id)||id<1)return res.status(400).json({mensagem:'Máquina inválida.'});maquinaModel.buscarPorId(id,req.usuarioAutenticado.empresaId).then(function(rows){if(!rows.length)return res.status(403).json({mensagem:'Máquina não autorizada.'});req.maquinaAutorizada=rows[0];next()}).catch(next);}
module.exports={iniciar:iniciar,encerrar:encerrar,exigir:exigir,exigirMaquina:exigirMaquina,ler:ler,assinar:assinar};
