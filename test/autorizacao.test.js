const test=require('node:test'),assert=require('node:assert/strict');
process.env.SESSION_SECRET='teste-seguro';
const a=require('../src/middlewares/autorizacao');
function res(){return {statusCode:200,headers:{},set(k,v){this.headers[k]=v;return this},status(n){this.statusCode=n;return this},json(v){this.body=v;return this}}}
test('sessão válida autoriza e ignora ids do frontend',()=>{let r=res();a.iniciar(r,{id:1,empresaId:2});let req={headers:{cookie:r.headers['Set-Cookie']},query:{empresaId:'999',usuarioId:'999'}},next=false;a.exigir(req,res(),()=>next=true);assert.equal(next,true);assert.equal(req.usuarioAutenticado.empresaId,2)});
test('ausência, expiração e adulteração retornam 401',()=>{for(const cookie of ['', 'aeroguard_session=abc.def']){let r=res();a.exigir({headers:{cookie}},r,()=>{});assert.equal(r.statusCode,401)}});
test('sessão expirada retorna 401',()=>{let cookie='aeroguard_session='+a.assinar({id:1,empresaId:2,exp:Date.now()-1}),r=res();a.exigir({headers:{cookie}},r,()=>{});assert.equal(r.statusCode,401)});
test('logout expira cookie',()=>{let r=res();a.encerrar(r);assert.match(r.headers['Set-Cookie'],/Max-Age=0/)})
test('exigirMaquina isola empresa da sessão',async()=>{const m=require('../src/models/maquinaModel'),old=m.buscarPorId;m.buscarPorId=(id,empresa)=>Promise.resolve(id===7&&empresa===2?[{id:7}]:[]);let req={usuarioAutenticado:{empresaId:2},params:{maquinaId:'7'},query:{empresaId:'999'}},r=res(),ok=false;a.exigirMaquina(req,r,()=>ok=true);await new Promise(x=>setImmediate(x));assert.equal(ok,true);req={usuarioAutenticado:{empresaId:2},params:{maquinaId:'8'},query:{empresaId:'2'}};r=res();a.exigirMaquina(req,r,()=>{});await new Promise(x=>setImmediate(x));assert.equal(r.statusCode,403);m.buscarPorId=old;});
