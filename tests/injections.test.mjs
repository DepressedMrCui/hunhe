import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openState} from '../companion-gate/providers/state.js';
import {packPrompt} from '../runtime/budget.mjs';
import {mountOwnerToneTool} from '../companion-gate/features/owner-tone-tool.js';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-detail-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {injectionLog}=await import('../runtime/injections.mjs');

test('按实际发送的上下文写回命中并隔离角色感受',async t=>{
  const rt=await bootstrap();
  let app=engine(rt),out,status=200;
  const calls=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    calls.push(JSON.parse(raw).messages);
    res.writeHead(status);
    res.end(JSON.stringify({usage:{prompt_tokens:311,completion_tokens:38,prompt_tokens_details:{cached_tokens:17}},
      choices:[{finish_reason:'stop',message:{reasoning_content:'绝不记录这个字段',content:JSON.stringify(out)}}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{app.close();server.close()});
  const cfg={url:'http://127.0.0.1:'+server.address().port+'/v1',qqUrl:'ws://127.0.0.1:3001',owner:'123456',model:'fake',priceIn:1,priceOut:1,temperature:0.2,key:'secret-this-run'};
  await app.action('configure',cfg);
  const detail=()=>app.action('injections');
  const graph=rt.memoryManager;
  const frozen=graph.create({text:'哥哥一直照顾我，供我上魔法大学。',tags:['哥哥','大学']}).item;
  graph.update(frozen.id,{level:'core',frozen:true});
  const recent=graph.create({text:'昨晚在公园看到了红松鼠。',kind:'发生时',tags:['松鼠']}).item;
  const hits=id=>rt.modules.whale.graph().nodes.find(x=>x.id===id).hits;
  const sql=openState({...rt.config,stateDir:rt.paths.stateDir});
  sql.write(data=>data.put('memory','diary-test',{layer:'L2',id:'diary-test',createdAt:Date.now(),text:'在海边捡了蓝色贝壳。',tags:['贝壳'],hits:0}));
  const tone={cue_hit:'提前准备好理毛的梳子',energy_delta:0,inner_shift:'心里又甜又得意。',mood_delta:2,score:1,trigger_hit:false,want_hit:true};
  await t.test('预览不记账，冻结条目和近期补充各命中一次，模型建议与状态分列',async()=>{
    rt.modules.whale.forChat('哥哥',Date.now(),true,[]);
    assert.equal(hits(frozen.id),0);
    out={reply:'好，哥哥。',tone};
    const s=await app.action('chat',{text:'哥哥提前帮你准备了梳子。'});
    const {selected:r}=await detail();
    assert.equal(r.id,s.messages.at(-1).turnId);
    assert.match(calls[0][0].content,/inner_shift/);
    assert.deepEqual(r.input,JSON.parse(calls[0][1].content));
    assert.equal(r.usage.input,311);assert.equal(r.usage.output,38);assert.equal(r.usage.cached,17);
    assert.equal(r.hits.length,2);
    assert.equal(r.hits[0].match.tag,'哥哥');assert.ok(r.hits[0].match.score>0);
    assert.equal(r.hits[1].reason,'近期补充');
    assert.ok(r.hits.every(x=>x.counted));
    assert.deepEqual(r.evaluation.proposal,tone);
    assert.deepEqual(r.evaluation.result.applied,{mood:2,energy:0});
    assert.equal(r.evaluation.change.mood[1],s.snapshot.mood);
    assert.equal(s.score,0);
    assert.equal(hits(frozen.id),1);assert.equal(hits(recent.id),1);
    assert.ok(rt.modules.whale.graph().nodes.find(x=>x.id===frozen.id).lastHitAt);
    assert.doesNotMatch(JSON.stringify(s),/心里又甜又得意|绝不记录这个字段/);
    assert.doesNotMatch(readFileSync(join(dir,'injections.json'),'utf8'),/secret-this-run|绝不记录这个字段/);
    await detail();assert.equal(hits(frozen.id),1);
  });
  await t.test('踩雷优先，实际核定方向与模型建议分开，旧评分不会喂回模型',async()=>{
    out={reply:'我想先静一会儿。',tone:{...tone,trigger_hit:true,energy_delta:2}};
    await app.action('chat',{text:'哥哥的事呢？'});
    const {selected:r}=await detail();
    assert.equal(r.evaluation.result.score,-2);
    assert.deepEqual(r.evaluation.result.applied,{mood:-2,energy:0});
    assert.equal(r.evaluation.proposal.score,1);
    assert.doesNotMatch(calls.at(-1)[1].content,/心里又甜又得意/);
  });
  await t.test('L2 日记和直接匹配去重，普通接话不评分',async()=>{
    out={reply:'蓝色的。'};
    await app.action('chat',{text:'翻翻日记，那枚贝壳什么颜色？'});
    const {selected:r}=await detail();
    assert.equal(r.hits.filter(h=>h.id==='diary-test').length,2);
    assert.ok(r.hits.every(h=>h.counted));
    assert.equal(sql.read(data=>data.get('memory','diary-test')).hits,1);
    assert.equal(r.evaluation,undefined);
  });
  await t.test('接口失败和无效回复不累加，内部字段不能当成台词',async()=>{
    const n=hits(frozen.id);
    status=500;
    await assert.rejects(app.action('chat',{text:'哥哥'}),/500/);
    status=200;out={reply:'inner_shift: 我的感受'};
    await assert.rejects(app.action('chat',{text:'哥哥'}));
    assert.equal(hits(frozen.id),n);
    assert.equal((await detail()).selected.valid,false);
  });
  await t.test('重启可读，换主人后不可读取之前的注入记录',async()=>{
    const {items}=await detail();
    app.close();app=engine(await bootstrap());
    assert.equal((await detail()).items.length,items.length);
    await app.action('configure',{...cfg,owner:'654321'});
    assert.equal((await detail()).items.length,0);
    await assert.rejects(app.action('injections',{id:items[0].id}));
  });
});

test('按预算裁剪结果记账，重复正文按位置匹配，重复回调不重复计数',()=>{
  const list=Array.from({length:6},(_,i)=>({id:'g'+i,store:'graph',text:'星'.repeat(180)}));
  const used=[];
  const rt={config:{},modules:{whale:{}},memoryManager:{recordHits(ids){used.push(...ids);return {ids}}}};
  const log=injectionLog(rt,()=>'isolated',assert.fail);
  const packed=packPrompt('',JSON.stringify({context:{memories:list.map(x=>x.text)}}),1100,'chat');
  const n=JSON.parse(packed.input).context.memories.length;
  assert.ok(n>0&&n<6);
  const trace=log.begin('本地对话',(...args)=>{for(let i=0;i<2;i++)args.at(-1)(packed.input,packed.stats,true)},{memories:list},{});
  trace.ask('chat','','');trace.finish();
  assert.deepEqual(used,list.slice(0,n).map(x=>x.id));
});

test('跨小时重置小时额度，保留当天累计，日额度满后不再奖励',()=>{
  const folder=mkdtempSync(join(tmpdir(),'soul-tone-'));
  const session={id:'test'},call={agent:{session},callId:'t'};
  let tool;
  mountOwnerToneTool({tools:{register:t=>tool=t}},{stateDir:folder,writes:{applyEvent(){}},testSessionId:'test',sessions:new Map([[session,{turn:'t'}]])});
  const file=join(folder,'owner-tone.json');
  const p={want_hit:true,score:1,mood_delta:1,energy_delta:2};
  tool.execute(p,call);
  const last=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...last,hour:'previous',hourEnergy:3,dayEnergy:3}));
  assert.equal(tool.execute(p,call).applied.energy,1);
  assert.equal(tool.execute(p,call).applied.energy,0);
});
