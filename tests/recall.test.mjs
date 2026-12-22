import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tokens } from '../companion-gate/core/tokens.js';
import { rankMemories } from '../companion-gate/core/memory-rank.js';
import { openWhale } from '../companion-gate/providers/whale.js';

const query='上次的缎带，谢谢卖家呀。这次又到我发挥的时候了[表情319]';
const now=Date.parse('2026-12-16T12:00:00+08:00');
const old=now-10*86400000;
const noise=[
  {id:'dream',text:'我在午睡的时候做梦了',created:now},
  {id:'photo',text:'下午拍照的时候也没停下'},
  {id:'frozen',text:'这是有原因的',level:'core',frozen:true,tags:['是有','我在']},
  {id:'picture',text:'[图片] [表情319]',frozen:true}
];
const memories=Array.from({length:7},(_,i)=>({id:'r'+i,layer:i%2?'L1':'L2',createdAt:old,state:'archived',
  text:i<2?'去布料市场找摊主退缎带':'之前买的缎带颜色有问题'}));
const corpus=[...noise,...memories,...Array.from({length:75},(_,i)=>({id:'b'+i,text:'下午散步，喝咖啡。'}))];
const rank=(q,rows=corpus)=>rankMemories(q,rows,[['r0','dream',1],['dream','frozen',1]],2,now);

test('中文分词过滤口语、标点、纯数字与消息占位符',()=>{
  assert.deepEqual([...tokens(query)],['缎带','卖家','发挥']);
  assert.equal(tokens('[表情319]【图片】[CQ:face,id=319] [表情:抱抱] [图片] 👍').size,0);
  assert.deepEqual([...tokens('Steam Ｓｔｅａｍ Q版 Live2D')].filter(t=>t.includes('steam')||t.includes('live')),['steam','live2d']);
});
test('超过三天且无 level 的七条历史记忆全部过线，图边和永冻不带入无关项',()=>{
  const {scores,df}=rank(query);
  assert.equal(df.get('缎带'),7);
  assert.deepEqual([...scores.keys()].sort(),memories.map(m=>m.id));
  assert.ok(scores.get('r0')>scores.get('r4'));
  assert.equal(rank('缎带').scores.size,7);
  assert.equal(rank('丝带').scores.size,7);
  assert.equal(rank('卖家').scores.size,2);
  assert.ok(rank('摊主').scores.get('r0')>rank('卖家').scores.get('r0'));
  assert.equal(rank('丝带 缎带').scores.get('r0'),rank('缎带').scores.get('r0'));
});
test('单字、闲聊和单个高频词不能靠权重越过门槛',()=>{
  for(const text of ['我在的时候也没什么[图片]','今天也是这样呀','是有','缎','表情319','咖啡','[图片]','嗯嗯']){
    assert.equal(rank(text).scores.size,0,text);
  }
  assert.equal(rank('咖啡',[...corpus,{id:'tagged',text:'日常饮品',tags:['咖啡']}]).scores.size,1);
});
test('试查与正式聊天一致，跨范围隔离，日记须明确询问，关闭召回不附加日记',()=>{
  const memoryDir=mkdtempSync(join(tmpdir(),'soul-recall-'));
  const binding={roleId:'测试',conversationKey:'private:100'};
  const put=(name,data)=>writeFileSync(join(memoryDir,name),JSON.stringify(data));
  mkdirSync(join(memoryDir,'state'));
  mkdirSync(join(memoryDir,'data','日记'),{recursive:true});
  put('binding.json',binding);
  put('state/mind_graph.json',{nodes:[...corpus,
    {id:'private',scope:'group',text:'缎带 摊主',tags:['缎带']},
    {id:'gone',archived:true,text:'缎带 摊主',tags:['缎带']}],edges:[['r0','dream',1]]});
  put('data/日记/测试.jsonl',{id:'day',时间:'2026-12-16 08:00',内容:'早上喝咖啡'});
  const w=openWhale({...binding,memoryDir});
  const trial=w.forChat(query,now,true),actual=w.forChat(query,now);
  assert.equal(trial.facts.length,6);
  assert.equal(openWhale({...binding,memoryDir,memory:{limit:3}}).forChat(query,now).facts.length,3);
  assert.equal(openWhale({...binding,memoryDir,memory:{limit:10}}).forChat(query,now).facts.length,7);
  assert.deepEqual(trial.facts.map(x=>x.id),actual.facts.map(x=>x.id));
  assert.ok(actual.facts.every(x=>/^r/.test(x.id)&&!x.match));
  assert.ok(trial.facts[0].match.words.includes('卖家→摊主'));
  assert.equal(actual.diary.length,0);
  assert.equal(w.forChat('最近发生了什么',now).diary.length,1);
  const disabled=openWhale({...binding,memoryDir,memory:{enabled:false}});
  assert.equal(disabled.forChat('最近发生了什么',now).diary.length,0);
  assert.equal(disabled.forChat(query,now).facts.length,0);
  assert.equal(disabled.forChat(query,now,true).facts.length,6);
});
