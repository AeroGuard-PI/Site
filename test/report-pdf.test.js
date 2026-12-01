const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateReportPdf,validateReportPayload}=require('../src/services/reportPdfService');
const example=require('../docs/report-system/exemplos/cpu-report.v1.json');
const copy=()=>structuredClone(example);
test('CPU PDF and concurrency',async()=>{const first=generateReportPdf(copy());await assert.rejects(generateReportPdf(copy()),{code:'REPORT_BUSY'});const pdf=await first;assert.equal(pdf.subarray(0,5).toString(),'%PDF-');assert.ok(pdf.length>10000);});
test('rejects malformed payloads',()=>{for(const mutate of [p=>delete p.company,p=>p.charts[0].series[0].values.pop(),p=>p.indicators[0].value=Infinity,p=>p.tables[0].rows[0].pop(),p=>p.period.end=p.period.start]){const p=copy();mutate(p);assert.throws(()=>validateReportPayload(p),{code:'INVALID_REPORT_PAYLOAD'});}});
test('generic report with nulls and optional sections absent',async()=>{const p=copy();p.report.type='memory-analysis';p.indicators=[{key:'memory.current',label:'Memória',value:null,unit:'%'}];delete p.charts;delete p.history;delete p.tables;assert.equal((await generateReportPdf(p)).subarray(0,5).toString(),'%PDF-');});
test('zero circular and gaps',async()=>{const p=copy();p.charts[0].series[0].values[2]=null;p.charts[2].segments.forEach(s=>s.value=0);assert.equal((await generateReportPdf(p)).subarray(0,5).toString(),'%PDF-');});
