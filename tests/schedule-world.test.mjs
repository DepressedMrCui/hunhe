import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-world-'));
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {daytypeLoss}=await import('../companion-gate/core/economy.js');
const {guide,prepareImport}=await import('../runtime/import.mjs');
const date='2026-12-21',dayType={name:'结界实训日',load:'high'},affect={mood:1,energy:-2};
const items=[{start:'00:00',end:'08:00',activity:'睡觉'},{start:'08:00',end:'24:00',activity:'结界实训与课后休整'}];
const stories=[{id:'s1',kind:'好的',tag:'术式共鸣',time:'10:10',halfLifeH:2,delta:{mood:3,energy:1},
  text:'在实训室试着转了半圈符文石，整面结界终于同时亮了起来。'}];

test('新日型按负荷结算，原有名称归类优先，未归类旧日型仍不扣分',()=>{
  const loss=t=>daytypeLoss(t,60);
  assert.equal(loss(dayType).type.id,'high');
  assert.equal(loss({name:'轮值日',load:'normal'}).type.id,'normal');
  assert.equal(loss({name:'登岸休整日',load:'rest'}).type.id,'rest');
  assert.equal(loss({name:'市集日',load:'none'}).type,null);
  assert.equal(loss('上班日').type,null);
  assert.deepEqual(loss({name:'休息日',load:'high'}),loss('休息日'));
});

test('外部模板、导入预检和曲线接受自定义日型及故事，拒绝非法字段',async()=>{
  const rt=await bootstrap();
  assert.doesNotMatch(guide(),/上班日|摸鱼日|tag 仅/);
  const pack=[{kind:'month',start:date,end:date,days:[{date,dayType,affect}]},
    {kind:'days',days:[{date,items}]},{kind:'stories',days:[{date,stories}]}]
    .map(p=>({role:'测试',format:'soul/1',...p}));
  const preview=p=>prepareImport(rt,JSON.stringify(p)).summary;
  assert.equal(preview(pack).curves[0].name,dayType.name);
  for(const bad of [{name:''},{name:'x\ny'},{name:'长'.repeat(25)},{name:'试炼日',load:'extreme'},{name:'日',extra:1}]){
    const copy=structuredClone(pack);copy[0].days[0].dayType=bad;
    assert.throws(()=>preview(copy));
  }
  const legacy=structuredClone(pack);
  legacy[0].days[0].dayType={name:'上班日'};
  legacy[2].days[0].stories[0].tag='灵感来了';
  assert.equal(preview(legacy).curves[0].name,'上班日');
  legacy[2].days[0].stories[0].tag=' ';
  assert.throws(()=>preview(legacy));
});

test('分层排期不混入默认作息，审核、重启保留角色世界和标签，另一个世界可独立试排',async t=>{
  const rt=await bootstrap(),app=engine(rt);
  t.after(()=>app.close());
  const card='我生活在现代奇幻异世界，是魔法大学的学生。';
  rt.persona.write({personaFull:card,personaCore:card});
  await app.action('configure',{model:'fake',url:'http://127.0.0.1:13001/v1',qqUrl:'ws://127.0.0.1:3001',
    owner:'123456',priceIn:0,priceOut:0,temperature:0});
  let response,input,system;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const [rule,user]=JSON.parse(options.body).messages;
    system=rule.content;input=JSON.parse(user.content);
    return Response.json({choices:[{message:{content:JSON.stringify(response)}}]});
  });
  const generate=async(kind,setting='')=>(await app.action('generate',{kind,date,setting})).drafts[0];
  for(const [kind,data] of Object.entries({types:{dayType,affect},items:{items},stories:{stories}})){
    response={days:[{date,...data}]};
    const draft=await generate(kind);
    assert.match(system,/世界观/);
    assert.doesNotMatch(system+JSON.stringify(input),/上班日|摸鱼日|工作开会|拍摄顺利/);
    assert.equal(input.context.persona,card);
    assert.equal(input.context.date,undefined);
    assert.equal(input.days[0].weekday,'星期一');
    assert.deepEqual(input.days[0].dayType,kind==='types'?undefined:dayType);
    assert.deepEqual(input.days[0].items,kind==='stories'?items:undefined);
    await app.action('decide',{action:'approve',id:draft.id,value:draft.value});
  }
  const day=(await bootstrap()).modules.life.preview(date).day;
  assert.deepEqual(day.dayType,dayType);
  assert.deepEqual(day.stories,stories);
  response={date,dayType:{name:'远洋轮值日',load:'normal'},affect};
  const setting='近代远洋帆船上的领航员';
  const d=await generate('types',setting);
  assert.equal(input.setting,setting);
  assert.deepEqual(input.days,[{date,weekday:'星期一'}]);
  assert.equal(d.value[0].dayType.name,'远洋轮值日');
  assert.equal(rt.persona.read().values.personaFull,card);
  assert.deepEqual(rt.modules.life.preview(date).day.dayType,dayType);
  response={days:[{date:'2026-12-19',dayType,affect}]};
  await assert.rejects(generate('types'),/日期或天数/);
});
