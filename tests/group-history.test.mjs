import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groupHistory,keepGroup} from '../runtime/group-history.mjs';
import {packPrompt} from '../runtime/budget.mjs';

const a='111111',b='222222';
const pair=(peer,text)=>[{role:'user',peer,name:'同名',text},{role:'assistant',text:'回信'+text}];
const history=rows=>groupHistory(rows,a,id=>id===a?'成员甲':'成员乙');
const pack=(rows,window)=>packPrompt('',JSON.stringify({context:history(rows),speaker:'成员甲',
  message:'我选的那个呢',visual:'新图内容'}),window,'group');

test('按人保留最近十轮，跨过百条群记录仍可追问，排除失败和断开的旧轮次',()=>{
  let rows=[{role:'assistant',text:'无主回复'}];
  for(let i=1;i<=12;i++)rows.push(...pair(a,'作品'+i));
  rows.push({role:'user',peer:a,text:'未回复',failed:true},{role:'assistant',text:'孤立'});
  rows.push({role:'user',peer:a,text:'缺失回答'});
  assert.equal(history(rows).recent.length,24);
  for(let i=1;i<=80;i++)rows=keepGroup([...rows,...pair(b,'闲聊'+i)]);
  const {recent,peerHistory}=history(JSON.parse(JSON.stringify(rows)));
  assert.equal(recent.length,30);assert.equal(recent[0].text,'闲聊66');
  assert.equal(peerHistory.length,10);assert.equal(peerHistory[0].question,'作品3');
  assert.equal(peerHistory.at(-1).answer,'回信作品12');
  assert.ok(rows.length<=120);
  for(let i=0;i<51;i++)rows=keepGroup([...rows,...pair(String(300000+i),'新人'+i)]);
  assert.deepEqual(history(rows).peerHistory,[]);
});

test('重合问答只发一次，裁去群记录后仍能读到个人完整问答和已识别的图片',()=>{
  const rows=pair(a,'选定的杯子');
  rows[0].visual='蓝白花纹';
  for(let i=0;i<14;i++)rows.push(...pair(b,'插话'.repeat(80)+i));
  const full=pack(rows,32768);
  assert.equal(full.stats.sharedTurns,1);
  assert.equal(full.stats.historyCount,30);
  assert.equal(full.input.split('蓝白花纹').length,2);
  const small=pack(rows,4096);
  const {context}=JSON.parse(small.input);
  assert.equal(small.stats.sharedTurns,0);
  assert.equal(context.peerHistory[0].visual,'蓝白花纹');
  assert.equal(context.peerHistory[0].answer,'回信选定的杯子');
  assert.equal(context.recent.length%2,0);
  assert.ok(small.stats.estimated<=2457);
});

test('小窗口优先留下当前发言人的上一轮首尾和本次来信，旧图可裁掉',()=>{
  const rows=[...pair(a,'更早'),...pair(a,'开始'+'长'.repeat(3000)+'结束'),...pair(b,'插话')];
  rows[2].visual='旧图'.repeat(900);
  const {input,stats}=pack(rows,2048);
  const {context,message,visual}=JSON.parse(input);
  assert.equal(message,'我选的那个呢');assert.equal(visual,'新图内容');
  assert.deepEqual(context.recent,[]);assert.equal(context.peerHistory.length,1);
  const last=context.peerHistory[0];
  assert.equal(last.visual,undefined);
  assert.match(last.question,/^开始.*中间省略.*结束$/);
  assert.match(last.answer,/^回信开始.*中间省略.*结束$/);
  assert.ok(stats.estimated<2048);assert.equal(stats.historyCount,2);
});
