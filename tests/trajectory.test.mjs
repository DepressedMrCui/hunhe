import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {openTrajectory,nextMonth} from '../runtime/trajectory.mjs';
import {openLife} from '../companion-gate/providers/life.js';

const tmp=()=>mkdtempSync(join(tmpdir(),'soul-trajectory-'));
const base={occupation:'摄影师',progress:320,description:'拍摄人像',month:'2026-12'};
test('生活事件按上海时间截断，隔离未发生的当天事件和其他月份',()=>{
  const row={items:[{start:'00:00',end:'24:00',activity:'工作'}]};
  const story={id:'s1',time:'08:00',text:'今天到现场才发现租来的道具竟然比整间屋子还宽。',kind:'坏的',tag:'拍摄事故',delta:{mood:-3,energy:-1},halfLifeH:2};
  const day={...row,stories:[story,{...story,id:'s2',time:'14:00'}]};
  const cfg={defaultDay:row,dates:{'2026-11-30':day,'2026-12-01':day,'2026-12-02':day},timeZone:'Asia/Shanghai'};
  const now=new Date('2026-12-01T00:00:00Z');
  assert.deepEqual(openLife({lifeConfig:cfg}).elapsedStories('2026-12',now).map(x=>x.id),['s1']);
  assert.deepEqual(openLife({lifeConfig:{...cfg,stories:{enabled:false}}}).elapsedStories('2026-12',now),[]);
});
const response={diary:'这个月开始学画画。',reason:'有持续的兴趣和练习。',plan:['每周临摹一次'],decision:'continue',delta:0,carryIds:[],evidenceIds:[]};
function lab(){
  const dir=tmp(),calls=[];
  let date='2026-12-31';
  const open=()=>openTrajectory({dir,now:()=>({date}),ask:async(kind,prompt,json)=>{
    const input=JSON.parse(json);calls.push(input);
    return {...response,evidenceIds:[input.records[0].id]};
  }});
  const t=open();t.start(base);
  const add=(kind,day=1,focus='插画师',text=kind+' 记录')=>t.add({date:date.slice(0,8)+String(day).padStart(2,'0'),kind,focus,text});
  const submit=(extra={})=>{
    const {stamp,month,input}=t.view();
    t.submit({month,stamp,value:{...response,evidenceIds:input.records.map(x=>x.id),...extra}});
  };
  const decide=(action='approve')=>{const {draft,month}=t.view();t.decide({month,action,id:draft.id})};
  return {dir,t,calls,add,open,submit,decide,setDate:v=>date=v};
}
test('建议不能变技能，拒绝杜撰证据、跨月跳结、提前批准和过期草稿',async()=>{
  const {t,add,submit,decide,setDate}=lab();
  add('建议');add('建议');assert.equal(t.view().records.length,1);
  assert.throws(()=>submit({decision:'horizontal',target:'插画师'}),/自身意愿/);
  assert.throws(()=>submit({evidenceIds:['unknown']}),/找不到/);
  assert.throws(()=>submit({delta:12}),/主业/);
  assert.throws(()=>t.add({date:'2026-12-32'}),/日期/);
  assert.throws(()=>t.view('../../escape'),/月份/);
  await assert.rejects(t.generate({month:'2027-01'}),/顺序/);
  submit();assert.throws(()=>decide(),/自然月/);
  add('意愿');setDate('2027-01-02');assert.ok(t.view().stale);
  assert.throws(()=>decide(),/变化/);decide('reject');assert.equal(t.brief().career.progress,320);
});
test('横向探索保留主业，跨年复用月记里的实践，转职从零起步且可重启回读',async()=>{
  const {t,add,submit,decide,setDate,open,dir,calls}=lab();
  add('建议',1,'插画师','绝不重复传入的旧建议');add('实践',2);add('意愿',3);add('成果',4,'摄影师');
  const practice=t.view().records.find(x=>x.kind==='实践').id;
  setDate('2027-01-22');
  submit({decision:'horizontal',target:'插画师',delta:15,carryIds:[practice]});
  const old=t.view().draft;
  decide();assert.throws(()=>t.decide({month:'2026-12',id:old.id,action:'approve'}),/重复/);
  assert.deepEqual(t.brief().career,{occupation:'摄影师',progress:335,exploring:'插画师'});
  add('决定',1);assert.throws(()=>submit({decision:'restart',target:'插画师',evidenceIds:[practice,t.view().records[0].id]}),/至少两天/);
  add('实践',2);setDate('2027-02-06');
  submit({decision:'restart',target:'插画师',evidenceIds:[practice,...t.view().records.map(r=>r.id)]});
  decide();assert.equal(t.brief().career.progress,0);
  assert.equal(t.view('2027-01').journal.before.occupation,'摄影师');
  add('成果',1);setDate('2027-03-01');
  // Earlier journals and raw notes may be unavailable. Only January's capsule is needed.
  for(const file of ['2026-12.journal','2026-12.records','2027-01.records'])writeFileSync(join(dir,'trajectory',file+'.json'),'unreadable');
  const again=open();assert.equal(again.brief().career.occupation,'插画师');
  await again.generate({month:'2027-02'});
  assert.equal(calls[0].previous.month,'2027-01');
  assert.deepEqual(Object.keys(calls[0].previous).sort(),['career','carry','diary','month','plan']);
  assert.ok(!JSON.stringify(calls[0]).includes('旧建议'));
  assert.equal(calls[0].records.length,1);
});
test('无记录跳过模型，记录有上限，前后月份隔离，进度封顶',async()=>{
  const {t,add,calls,decide,setDate,submit}=lab();
  setDate('2027-01-31');add('成果',2,'摄影师');assert.equal(t.due(),'2026-12');
  await t.generate({month:t.due()});assert.equal(calls.length,0);decide();
  for(let i=0;i<94;i++)add('建议',3,'插画师','建议'+i);
  assert.equal(t.view().input.records.length,64);assert.equal(t.view().input.omitted,31);
  assert.ok(t.view().input.records.some(e=>e.kind==='成果'));
  for(let i=0;i<7;i++){
    const m=t.view().month;
    setDate(nextMonth(m)+'-02');
    submit({delta:100,evidenceIds:[t.view().records.find(x=>x.kind==='成果').id]});decide();
    add('成果',1,'摄影师');
  }
  assert.equal(t.brief().career.progress,1000);
});
test('通过同一次对话提取职业建议，补录月记经自动草拟和审核进入日程，模型不读全量会话',async t=>{
  process.env.SOUL_PROFILE='test';process.env.SOUL_TEST_DIR=tmp();
  const {bootstrap}=await import('../runtime/bootstrap.mjs');
  const rt=await bootstrap();
  const {engine}=await import('../runtime/engine.mjs');
  const e=engine(rt),requests=[];
  const server=createServer(async(req,res)=>{
    let str='';for await(const chunk of req)str+=chunk;
    const [system,user]=JSON.parse(str).messages;
    const input=JSON.parse(user.content);requests.push(input);
    const out=input.message?{reply:'我可以试试看。',trajectory:{focus:'绘画',kind:'建议',text:'对方提议学习绘画'}}:
      input.records?{...response,evidenceIds:[input.records[0].id]}:{days:[{date:input.days[0].date,dayType:{name:'上班日'},affect:{mood:0,energy:0}}]};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(out)}}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{e.close();server.close()});
  const op=(op,v={})=>e.action('trajectory',{op,...v});
  await e.action('configure',{model:'test',url:'http://127.0.0.1:'+server.address().port+'/v1',qqUrl:'ws://127.0.0.1:3001',owner:'',priceIn:0,priceOut:0,temperature:0.5});
  const date=rt.modules.life.at().date,month=nextMonth(date.slice(0,7),-1);
  await op('start',{...base,month});
  await e.action('chat',{text:'你想学习绘画吗？私人聊天测试标记'});
  assert.equal(requests.length,1);
  assert.equal((await e.action('trajectoryView',{month:date.slice(0,7)})).records[0].kind,'建议');
  await op('add',{kind:'实践',focus:'绘画',text:'临摹了花瓶',date:month+'-03'});
  await op('automatic',{enabled:true});e.tick();
  for(let i=0;i<150&&(await e.action('state')).busy;i++)await new Promise(r=>setTimeout(r,10));
  const {draft}=await e.action('trajectoryView');
  assert.ok(draft);assert.ok(!JSON.stringify(requests[1]).includes('私人聊天测试标记'));
  await op('decide',{month,id:draft.id,action:'approve'});
  await e.action('generate',{kind:'types',date});
  assert.deepEqual(requests[2].context.trajectory.plan,response.plan);
  assert.equal(requests.length,3);
});
