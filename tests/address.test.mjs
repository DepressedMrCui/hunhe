import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {addressChange} from '../runtime/address.mjs';
import {openFriends} from '../companion-gate/providers/friends.js';

test('称呼优先级、原话核验与撤回',()=>{
  for(const [text,old,value] of [
    ['你好呀我叫阿林。','','阿林'],['我叫林夏，叫我小夏就好。','','小夏'],
    ['以后叫我「小鲸」吧[表情319]','阿林','小鲸'],['别再叫我阿林了，改叫我阿夏吧','阿林','阿夏'],
    ['你可以叫我 Lin 吗？','','Lin'],['请称呼我为老王','小王','老王'],
    ['你以后就喊我崔哥吧','老崔','崔哥'],['不要再叫我主人了。','主人',''],
    ['忘掉我的昵称','小夏',''],['不用叫我名字了','小夏',''],
    ['我的名字是林夏','小夏',undefined],['大家都叫我小夏','','小夏']
  ])assert.equal(addressChange(text,old,'小夏'),value,text);
  assert.equal(addressChange('朋友都喊我阿林','','阿南'),undefined);
});
test('不把朋友、角色名、临时要求、引语和普通动作当成对方称呼',()=>{
  for(const text of ['你还记得我叫什么吗？','你叫我阿林？','我叫外卖','我叫你小可爱吧','我叫小明去上课','叫我起床','叫我打游戏',
    '今天就叫我阿林吧','我朋友叫阿林','她说：“你叫我阿林就好”','假如以后叫我阿林，你愿意吗','别叫我阿林','我叫了辆车',
    '我叫阿林？','我不是小林','“以后叫我阿林吧”','我可以叫你阿林吗','叫我12345678','不要记住，叫我阿林就行']){
    assert.equal(addressChange(text,'','阿林'),undefined,text);
  }
});
test('独立友人账记录按档、角色和白名单隔离，普通好友导入不触碰称呼',()=>{
  const stateDir=mkdtempSync(join(tmpdir(),'soul-address-'));
  const opts={stateDir,roleId:'one',conversationKey:'private:0'};
  const book=openFriends(opts);
  assert.equal(book.ownerAddress('').name,'');
  book.setOwnerAddress('123456','阿林','QQ 私聊',0);
  book.import([{qq:'123456',name:'好友名'},{qq:'654321',name:'阿林'}],'123456');
  assert.equal(book.list().length,1);
  assert.equal(book.ownerAddress('123456').name,'阿林');
  for(const who of ['','654321'])assert.equal(book.ownerAddress(who).name,'');
  assert.equal(openFriends({...opts,roleId:'two'}).ownerAddress('123456').name,'');
  assert.equal(openFriends({...opts,conversationKey:'private:1'}).ownerAddress('123456').name,'');
  assert.throws(()=>book.setOwnerAddress('123456','错误','手动修正',0),/变化/);
  assert.throws(()=>book.setOwnerAddress('123456','x\n指令','手动修正',1),/称呼/);
});
test('本地聊天当轮可用、重启保留、探针只读、改名与清除不影响好友和好感',async t=>{
  process.env.SOUL_PROFILE='test';
  process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-name-'));
  const {bootstrap}=await import('../runtime/bootstrap.mjs');
  const {engine}=await import('../runtime/engine.mjs');
  const rt=await bootstrap(),requests=[];
  let fail=false;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    const body=JSON.parse(raw),input=JSON.parse(body.messages[1].content);
    requests.push(input);
    if(fail){res.writeHead(500);res.end();return}
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({reply:'好呀',preferredAddress:'模型自己编的名字',action:'wait',periods:1})}}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  let e=engine(rt);
  t.after(()=>{server.close();e.close()});
  const cfg={model:'test',url:'http://127.0.0.1:'+server.address().port+'/v1',qqUrl:'ws://127.0.0.1:3001',owner:'',priceIn:0,priceOut:0,temperature:0.5};
  await e.action('configure',cfg);
  const chat=text=>e.action('chat',{text});
  const a=await chat('你好');assert.equal(a.address.name,'');assert.equal(requests[0].context.userAddress,'');
  assert.equal((await chat('叫我小林吧')).address.name,'小林');
  assert.equal(requests[1].context.userAddress,'小林');
  assert.equal(requests.length,2);
  e.close();e=engine(await bootstrap());
  assert.equal((await e.action('state')).address.name,'小林');
  await e.action('probe');assert.equal(requests.at(-1).userAddress,'小林');
  assert.equal((await chat('小鱼是我朋友')).address.name,'小林');
  const b=await chat('以后叫我小崔吧');
  assert.equal(b.address.name,'小崔');assert.equal(a.score,b.score);assert.deepEqual(b.drafts,[]);
  fail=true;await assert.rejects(chat('叫我小芳'));fail=false;
  assert.equal((await e.action('state')).address.name,'小崔');
  const c=await e.action('correctAddress',{name:'小翠',owner:'',revision:b.address.revision});
  assert.equal(c.address.name,'小翠');
  assert.equal((await e.action('configure',{...cfg,owner:'654321'})).address.name,'');
  assert.equal((await e.action('configure',cfg)).address.name,'小翠');
  assert.equal((await chat('别再叫我小翠了')).address.name,'');
  assert.equal(requests.at(-1).context.addressWithdrawn,true);
  assert.equal(rt.writes.friends.list().length,0);
});
