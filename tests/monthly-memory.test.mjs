import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMonthlyArchive,monthlyHighlight} from '../runtime/monthly-memory.mjs';
import {nextMonth,openTrajectory} from '../runtime/trajectory.mjs';
import {openWhale} from '../companion-gate/providers/whale.js';
const temp=()=>mkdtempSync(join(tmpdir(),'soul-monthly-'));
process.env.SOUL_PROFILE='test';process.env.SOUL_TEST_DIR=temp();
const {dir,bootstrap}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const summary='相机临时罢工时，你建议我找同事借备用相机，最后赶上了雪山拍摄。';
const memory={summary,tags:['备用相机','雪山'],evidenceIds:['f-test']};
const m='2026-12',date=m+'-05';
const example={month:m,diary:summary,at:Date.parse('2027-01-03'),evidence:[{id:'f-test',date}]};
test('月记重点只接受本月真实依据，旧月记、空月、草稿及重启兼容',()=>{
  for(const wrong of [{evidenceIds:['old']},{evidenceIds:['f-test','f-test']},{summary:'长'.repeat(161)},{tags:['我在的时候']}])
    assert.throws(()=>monthlyHighlight({memory:{...memory,...wrong}},m,[...example.evidence,{id:'old',date:'2026-11-05'}]));
  assert.equal(monthlyHighlight({memory:null},m,example.evidence),null);
  const folder=temp(),sub=join(folder,'trajectory');mkdirSync(sub);
  for(const [file,value] of [['2026-12.journal',example],['2027-01.journal',{...example,month:'2027-01',evidence:[]}],
    ['2027-02.draft',{...example,month:'2027-02'}]])writeFileSync(join(sub,file+'.json'),JSON.stringify(value));
  const archive=openMonthlyArchive(folder);
  assert.equal(archive.records().length,1);
  archive.approved(example);assert.equal(archive.records().length,1);
  assert.equal(archive.records()[0].text,summary);
  assert.deepEqual(archive.records(),openMonthlyArchive(folder).records());
});
test('私聊常量记忆与日记同路检索，明确指定年月、停用、分组隔离、索引增量',t=>{
  const oldHome=process.env.DSH_HOME;
  process.env.DSH_HOME=temp();
  t.after(()=>{if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome});
  const folder=join(process.env.DSH_HOME,'whale','state');
  mkdirSync(folder,{recursive:true});
  writeFileSync(join(folder,'mind_graph.json'),JSON.stringify({nodes:[],edges:[]}));
  const archive=openMonthlyArchive(temp());
  archive.approved({...example,memory});
  const localMemory={memoryAll:()=>[{layer:'L2',id:'diary1',text:'在海边捡贝壳',createdAt:example.at}]};
  const open=(options={})=>openWhale({conversationKey:'private:21',localMemory,monthlyArchive:archive,...options});
  const w=open(),now=Date.parse('2027-01-19T10:00:00+08:00');
  for(const q of ['上个月的月记','2026年12月的月记','去年十二月的月记','还记得备用相机吗','看看月记']){
    const recalled=w.forChat(q,now);
    assert.equal(recalled.facts[0].sourceRef,'月记/2026-12');
    assert.match(recalled.facts[0].text,/雪山拍摄/);
  }
  assert.equal(w.forChat('2026年11月的月记',now).facts.some(x=>x.kind==='career-month'),false);
  assert.equal(w.forChat('今天吃什么？',now).facts.length,0);
  assert.equal(w.forChat('海边捡贝壳',now).facts[0].id,'diary1');
  assert.equal(open({conversationKey:'group:21'}).indexDocuments().some(x=>x.kind==='career-month'),false);
  const disabled=open({memory:{enabled:false}});
  assert.deepEqual(disabled.indexDocuments(),[]);
  assert.equal(disabled.forChat('上个月的月记',now).facts.length,0);
  assert.equal(disabled.forChat('上个月的月记',now,true).facts.length,1);
  const doc=w.indexDocuments().find(x=>x.kind==='career-month');
  assert.equal(doc.text,summary);assert.equal(doc.contentHash.length,64);
  assert.deepEqual(w.resolveIndexHits([{...doc,text:'伪造内容'},doc],now),w.forChat('上个月的月记',now).facts);
  assert.deepEqual(w.resolveIndexHits([{...doc,scopeId:'other'}]),[]);
  assert.deepEqual(disabled.resolveIndexHits([doc]),[]);
  doc.tags.pop();assert.equal(w.indexDocuments().find(x=>x.id===doc.id).tags.length,2);
  archive.approved({...example,memory:{...memory,summary:summary+'后来还了相机。'}});
  assert.notEqual(w.indexDocuments().find(x=>x.id===doc.id).contentHash,doc.contentHash);
  assert.deepEqual(w.resolveIndexHits([doc]),[]);
});
test('64 条选材窗口保留已送达的求助回访',()=>{
  const rows=Array.from({length:140},(_,i)=>({id:'l'+i,kind:'生活',date,text:'日常'}));
  rows.splice(1,0,{id:'f-test',kind:'生活',date,source:'求助回访',text:summary});
  const t=openTrajectory({dir:temp(),now:()=>({date:'2027-01-10'}),events:()=>rows});
  t.start({occupation:'摄影师',progress:0,month:m});
  const {input}=t.view();
  assert.equal(input.records.length,64);
  assert.ok(input.records.some(x=>x.id==='f-test'));
});
test('同一次月结压缩求助建议，审核后入库，聊天按需唤醒，重启不重复',async t=>{
  const rt=await bootstrap();
  const month=nextMonth(rt.modules.life.at().date.slice(0,7),-1);
  const feedback=[{id:'f-test',owner:'',told:month+'-04',lane:'career',tag:'摄影师',result:'success',
    advice:'找同事借备用相机',reason:'同事在附近',reply:'如期拍完雪山照了'}];
  writeFileSync(join(dir,'outreach.json'),JSON.stringify({feedback,history:[],settings:{life:2,career:1,gap:60,help:1}}));
  const e=engine(rt),calls=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;
    const {messages}=JSON.parse(raw),input=JSON.parse(messages[1].content);calls.push(input);
    const out=input.records?{diary:'这是完整月记，只提供给下月结算。',memory,decision:'continue',delta:1,reason:'按时完成',
      evidenceIds:['f-test'],carryIds:[],plan:['准备影展']}:{reply:'嗯'};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(out)}}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{e.close();server.close()});
  await e.action('configure',{model:'mock',url:'http://127.0.0.1:'+server.address().port+'/v1',qqUrl:'ws://127.0.0.1:3001',owner:'',temperature:0,priceIn:0,priceOut:0});
  const op=(op,x={})=>e.action('trajectory',{month,op,...x});
  await op('start',{occupation:'摄影师',progress:1});
  await op('generate');
  assert.equal(calls.length,1);
  assert.match(calls[0].records[0].text,/备用相机/);
  const watch=()=>e.action('trajectoryView',{month});
  const {draft}=await watch();
  const docs=()=>rt.modules.whale.indexDocuments().filter(x=>x.kind==='career-month');
  assert.equal(docs().length,0);
  await op('decide',{id:draft.id,action:'reject'});
  assert.equal(docs().length,0);
  const {input,stamp}=await watch();
  await op('submit',{value:{...draft.result,evidenceIds:[input.records[0].id],carryIds:[],delta:1},stamp});
  await op('decide',{id:(await watch()).draft.id,action:'approve'});
  assert.equal(calls.length,1);
  assert.equal(docs().length,1);
  assert.equal(rt.modules.whale.info().layers.monthly,1);
  await e.action('chat',{text:'今天吃什么？'});
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/完整月记|雪山拍摄/);
  await e.action('chat',{text:'你还记得备用相机吗？'});
  assert.equal(calls.at(-1).context.memories.filter(x=>x.includes(summary)).length,1);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/完整月记/);
  const again=await bootstrap();
  assert.deepEqual(again.modules.whale.indexDocuments().filter(x=>x.kind==='career-month'),docs());
});
