const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const express = require('express');
const service = require('../src/services/cpuReportService');
const pdf = require('../src/services/reportPdfService');
const auth = require('../src/middlewares/autorizacao');
const machines = require('../src/models/maquinaModel');
const users = require('../src/models/usuarioModel');
const monitor = require('../src/models/monitoramentoModel');
process.env.SESSION_SECRET = 'teste-seguro';
const fim = new Date('2026-11-30T15:00:00Z');
const f = service.filtros({ periodo: '1h', referencia: fim.toISOString() }, fim);
const serie = Array.from({length:720}, (_, i) => ({ id:i+1, maquina_id:7, data_hora:new Date(+f.inicio+i*5000), valor:i>=120&&i<240 ? (i<144?95:85):40 }));
const ctx = { ...f, maquina:{id:7,hostname:'srv-teste'}, company:{id:2,name:'Empresa de teste'}, issuedBy:{id:1,name:'Emissor de teste'}, serie, anterior:serie.map(x=>({...x,data_hora:new Date(+x.data_hora-3600000),valor:30})), limites:{alerta:80,critico:90}, issuedAt:fim };
test('payload completo com cálculos reais da biblioteca analítica', () => {
    const p = service.montar(ctx); const v = Object.fromEntries(p.indicators.map(x=>[x.key,x.value]));
    assert.equal(p.indicators.length,8); assert.equal(p.charts.length,3); assert.equal(v['cpu.median'],40); assert.equal(v['cpu.peak'],95); assert.equal(v['cpu.sustained'],85); assert.equal(v['cpu.attention_duration'],480000); assert.equal(v['cpu.critical_duration'],120000); assert.equal(p.history.length,1); assert.equal(p.history[0].archived,null); assert.equal(p.dataCoverage.expectedCaptureCount,720); assert.ok(p.recommendations.length); assert.ok(Math.abs(p.charts[1].series[0].values.reduce((a,b)=>a+b,0)-100)<1e-8);
});
test('sem capturas ou limites inválidos não inventa sobrecarga', () => {
    const p=service.montar({...ctx,serie:[],anterior:[]}); assert.equal(p.charts.length,0); assert.ok(p.indicators.every(i=>i.value===null)); assert.equal(p.dataCoverage.ratio,0);
    const q=service.montar({...ctx,limites:{alerta:null,critico:90}}); assert.equal(q.indicators[1].value,40); assert.equal(q.indicators[4].value,null); assert.equal(q.charts.length,1);
});
test('filtros inválidos e períodos permitidos',()=>{for(const query of [{periodo:'2h'},{periodo:['1h']},{referencia:'x'},{referencia:'2099-01-01T00:00:00Z'}]) assert.throws(()=>service.filtros(query,fim),{code:'INVALID_REPORT_FILTER'});for(const periodo of ['1h','6h','24h','7d']) assert.equal(service.filtros({periodo},fim).periodo,periodo);});
test('histórico extenso limitado e lacunas preservadas',()=>{const p=service.montar({...ctx,serie:serie.filter((_,i)=>i<300||i>400)});assert.ok(p.charts[0].labels.length<=240);assert.ok(p.charts[0].series[0].values.includes(null));assert.equal(p.dataCoverage.gaps,1);});
test('rota HTTP autentica, isola empresa, valida filtros e entrega PDF',async t=>{
    const original = [machines.buscarPorId,users.identificarEmissor,monitor.serieCpu,monitor.limitesCpu];
    let calls=0;
    machines.buscarPorId=async(id,emp)=>id===7&&emp===2?[{id:7,hostname:'srv-teste'}]:[];
    users.identificarEmissor=async(id,emp)=>{assert.equal(id,1);assert.equal(emp,2);return [{id:1,nome:'Emissor de teste',empresaId:2,empresaNome:'Empresa de teste'}]};
    monitor.serieCpu=async(emp,id,a,b)=>{calls++;assert.equal(emp,2);assert.equal(id,7);return +b===+fim?serie:ctx.anterior};
    monitor.limitesCpu=async(emp,id)=>{assert.equal(emp,2);assert.equal(id,7);return [{nivel_alerta:'ALERTA',limite:80},{nivel_alerta:'CRÍTICO',limite:90}]};
    const app=express();app.use(express.json());app.use('/relatorios',require('../src/routes/relatorios'));const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    t.after(()=>{[machines.buscarPorId,users.identificarEmissor,monitor.serieCpu,monitor.limitesCpu]=original;server.close();});
    const base=`http://127.0.0.1:${server.address().port}/relatorios/cpu/`, cookie='aeroguard_session='+auth.assinar({id:1,empresaId:2,exp:Date.now()+60000}), headers={cookie};
    assert.equal((await fetch(base+'7')).status,401);assert.equal((await fetch(base+'8',{headers})).status,403);assert.equal((await fetch(base+'7?periodo=2h',{headers})).status,400);assert.equal(calls,0);
    const response=await fetch(base+'7?periodo=1h&empresaId=999&usuarioId=999&referencia='+encodeURIComponent(fim.toISOString()),{headers});assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/application\/pdf/);assert.equal(response.headers.get('cache-control'),'no-store');const buffer=Buffer.from(await response.arrayBuffer());assert.equal(buffer.subarray(0,5).toString(),'%PDF-');assert.equal(calls,2);const post = (id, body, cookieHeaders = headers) => fetch(base+id+'?periodo=1h&referencia='+encodeURIComponent(fim.toISOString()), {method:'POST',headers:{...cookieHeaders,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await post('7',{archivedCaptureIds:['121']},{})).status,401);
    assert.equal((await post('8',{archivedCaptureIds:['121']})).status,403);
    assert.equal((await post('7',{archivedCaptureIds:[{}]})).status,400);
    const archived = await post('7',{archivedCaptureIds:['121']}); assert.equal(archived.status,200); assert.equal(Buffer.from(await archived.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
    if(process.env.CPU_REPORT_TEST_OUTPUT)fs.writeFileSync(process.env.CPU_REPORT_TEST_OUTPUT,buffer);
});

test('arquivamento informado só marca episódios recalculados, sem alterar indicadores', () => {
    const baseline = service.montar(ctx);
    const marked = service.montar({...ctx, archivedCaptureIds: service.validarArquivamento({archivedCaptureIds:['121','999999']})});
    assert.equal(marked.history[0].archived,true);
    assert.deepEqual(marked.indicators,baseline.indicators);
    assert.deepEqual(marked.charts,baseline.charts);
    assert.equal(service.montar({...ctx, archivedCaptureIds: new Set(['999999'])}).history[0].archived,false);
    assert.equal(service.montar({...ctx, archivedCaptureIds: new Set()}).history[0].archived,false);
});
test('arquivamento rejeita tipos e volumes inválidos', () => {
    for (const body of [null,{}, {archivedCaptureIds:[1]}, {archivedCaptureIds:['x']}, {archivedCaptureIds:Array(1001).fill('1')}]) assert.throws(()=>service.validarArquivamento(body),{code:'INVALID_REPORT_FILTER'});
});
