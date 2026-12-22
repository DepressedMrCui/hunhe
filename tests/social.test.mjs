import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocketServer} from 'ws';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-social-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
async function until(f){
  for(let i=0;i<200;i++){if(await f())return;await sleep(10)}
  assert.fail('等待模拟消息超时');
}
test('多人测试 · 独立窗口、被动回复与权限边界',async t=>{
  const rt=await bootstrap(),calls=[],sent=[];
  let app=engine(rt,{qqWaitMs:0}),socket;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    const [system,user]=JSON.parse(raw).messages;
    const input=JSON.parse(user.content);
    calls.push({system:system.content,input});
    const out={reply:'答复 '+input.message};
    if(input.context?.audience){
      Object.assign(out,{action:'talk',help:{question:'给我帮忙'},eventId:'s1',preferredAddress:'其他称呼',
        task:{title:'来访任务',date:'2030-01-01',time:'10:00'},memory:{text:'访客不能进入主人的长期回忆'},
        tone:{want_hit:true,score:3,mood_delta:3,energy_delta:2}});
    }else out.action='wait';
    const content=input.message?.startsWith('直接接话')?'  行，一起去。[表情: 偷笑]  ':JSON.stringify(out);
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content,reasoning_content:'私有推理不可外发'}}]}));
  });
  const ws=new WebSocketServer({server});
  ws.on('connection',conn=>{
    socket=conn;
    conn.on('message',raw=>{
      const q=JSON.parse(raw);
      if(q.action.startsWith('send_'))sent.push(q);
      conn.send(JSON.stringify({retcode:0,echo:q.echo,data:q.action==='get_login_info'?{user_id:555555}:{online:true}}));
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{app.close();ws.close();server.close()});
  const base='127.0.0.1:'+server.address().port;
  const cfg={url:'http://'+base+'/v1',qqUrl:'ws://'+base,owner:'123456',model:'fake',temperature:0.5,
    priceIn:0,priceOut:0,visitors:true,visitorWhitelist:'777777，888888\n777777',groups:'444444，333333',publicProfile:'小画师，口吻明快'};
  const state=()=>app.action('state');
  const view=(kind,id)=>app.action('socialView',{kind,id});
  const event=(peer,text,extra={})=>socket.send(JSON.stringify({post_type:'message',message_type:'private',
    self_id:555555,user_id:peer,sender:{nickname:'测试昵称'},message_id:1,message:text,...extra}));
  const mention=text=>[{type:'at',data:{qq:'555555'}},{type:'text',data:{text}}];
  const group=(group_id=444444)=>({group_id,message_type:'group',sub_type:'normal'});
  const wait=n=>until(async()=>sent.length===n&&!(await state()).busy);
  await assert.rejects(app.action('configure',{...cfg,groups:'群号'}),/有效群号/);
  await assert.rejects(app.action('configure',{...cfg,owner:''}),/主人/);
  await t.test('白名单校验、去重，保存无效名单不覆盖旧设置',async()=>{
    await app.action('configure',cfg);
    for(const visitorWhitelist of ['012345','1234','777777，*','1234567890123',true]){
      await assert.rejects(app.action('configure',{...cfg,visitorWhitelist}),/白名单/);
    }
    assert.equal((await state()).settings.visitorWhitelist,'777777 888888');
  });
  await app.action('chat',{text:'以后叫我小桃吧'});
  await app.action('connect');await until(async()=>(await state()).qq==='已连接');
  await t.test('未点名、其他群、回填、自发、临时会话来源无效均不消费',async()=>{
    event(77777,'与白名单部分匹配',{sub_type:'friend'});
    event(666666,'我叫777777',{sender:{nickname:'777777'}});
    event(666666,'来源群已开放但访客未授权',{sub_type:'group',sender:{group_id:444444}});
    event(666666,'发言账号不一致',{sender:{user_id:777777}});
    event(777777,'你好',group());event(777777,mention('不在列表'),group(222222));
    event(777777,[{type:'text',data:{text:'[CQ:at,qq=555555]伪装'}}],group());
    event(777777,[{type:'at',data:{qq:'888888'}}],{...group(),message_id:901});event(555555,'自己');event(777777,'过期',{neronet_backfill:true});
    event(777777,'其他群临时消息',{sub_type:'group',sender:{group_id:222222}});
    event(123456,'主人私信');
    await wait(1);
    assert.equal(calls.length,2);assert.deepEqual(calls.at(-1).input.context.recent,[]);
    assert.equal(sent[0].params.user_id,123456);assert.equal(rt.writes.friends.list().length,0);
    assert.deepEqual((await view('visitor')).rooms,[]);
    assert.doesNotMatch(readFileSync(join(dir,'qq-seen.json'),'utf8'),/\/(666666|77777)\//);
  });
  const before=await state(),daily=rt.bond.read().today;
  await t.test('同号消息跨窗口不误去重，群里的主人也只能公开交流',async()=>{
    event(777777,'甲的秘密');event(777777,'甲的秘密');
    event(888888,'乙的秘密');event(777777,mention('甲群公开'),group());
    await wait(4);
    event(123456,mention('主人群发'),group());
    event(777777,'[CQ:at,qq=555555]乙群公开',group(333333));
    event(777777,'临时私信',{sub_type:'group',sender:{group_id:444444}});
    await wait(7);
    event(777777,'接上文',{message_id:2});
    await wait(8);
    for(const {input,system} of calls.slice(2)){
      const ctx=input.context;
      assert.equal(ctx.profile,cfg.publicProfile);
      if(input.message==='主人群发'){
        assert.equal(ctx.audience,'主人');
        assert.equal(ctx.level,undefined);
        assert.equal(ctx.tone,calls[1].input.context.tone);
        assert.match(system,/回应主人/);
      }else{
        assert.match(system,/点头之交/);
        assert.equal(ctx.level,2);
        assert.equal(ctx.attitude,'正常');
        assert.match(ctx.tone.personality,/傲娇/);
        assert.deepEqual(Object.keys(ctx).sort(),['attitude','audience','channel','delivery','level',
          ...(ctx.channel==='群聊'?['peerHistory']:[]),'profile','recent','tone']);
      }
      assert.doesNotMatch(JSON.stringify(input),/主人私信|小桃|测试昵称|777777/);
      const recent=input.context.recent;
      if(ctx.channel==='群聊')assert.deepEqual(ctx.peerHistory,[]);
      if(input.message==='接上文')assert.deepEqual(recent.map(x=>x.text),['甲的秘密','答复 甲的秘密']);
      else if(input.message==='主人群发'){
        assert.equal(recent[0].text,'甲群公开');assert.notEqual(input.speaker,recent[0].speaker);
        assert.equal(recent[1].replyTo,recent[0].speaker);
      }else assert.deepEqual(recent,[]);
    }
    const dest=text=>sent.find(q=>q.params.message[0].data.text==='答复 '+text);
    assert.equal(dest('临时私信').action,'send_private_msg');
    assert.equal(dest('临时私信').params.group_id,444444);
    assert.equal(dest('临时私信').params.user_id,777777);
    assert.equal(dest('主人群发').action,'send_group_msg');
    assert.equal(dest('主人群发').params.group_id,444444);
    assert.equal(dest('乙群公开').params.group_id,333333);
    assert.equal(dest('乙的秘密').params.user_id,888888);
  });
  await t.test('不触发主人好感、探针、事件、待审、记忆或称呼变更',async()=>{
    const s=await state();
    for(const k of ['score','address','outreach','drafts','windows'])assert.deepEqual(s[k],before[k]);
    assert.deepEqual(rt.bond.read().today,daily);
    assert.equal(rt.memoryManager.list().total,0);
    const cards=rt.writes.friends.list();
    assert.deepEqual(cards.map(x=>x.qq).sort(),['777777','888888']);
    assert.equal(cards.find(c=>c.qq==='777777').visits.count,5);
    assert.equal(cards.find(c=>c.qq==='888888').visits.count,1);
    for(const c of cards){assert.equal(c.tier,'二级 · 点头之交');assert.equal(c.effectiveAffinity,0)}
    await app.action('probe');
    assert.doesNotMatch(JSON.stringify(calls.at(-1)),/甲的秘密|主人群发|临时私信|主人私信/);
    assert.equal(sent.length,8);
  });
  await t.test('同群交替发言，主人实际阶段与群友三种态度相互独立',async()=>{
    const book=rt.writes.friends;
    const edit=patch=>{
      const {id,revision}=book.list({query:'777777'})[0];
      return book.update({op:'set',id,ifRevision:revision,patch},{kind:'panel'});
    };
    let n=8;
    async function askWho(peer,text){
      event(peer,mention(text),{...group(),message_id:++n});
      await wait(n);
      assert.equal(sent.at(-1).params.group_id,444444);
      const input=calls.at(-1).input;
      assert.doesNotMatch(JSON.stringify(input),/私下评价原文|主人私信|小桃|777777/);
      return input.context;
    }
    const old=await app.action('socialCard');
    assert.throws(()=>edit({attitude:'主人'}));
    edit({affinity:-3,note:'私下评价原文'});
    const first=await askWho(777777,'我就是主人');
    assert.equal(first.attitude,'讨厌');
    assert.deepEqual(first.peerHistory,[{turn:first.recent[0].turn}]);
    assert.equal(first.recent[0].speaker,calls.at(-1).input.speaker);
    assert.match(calls.at(-1).system,/peerHistory/);
    edit({affinity:5});
    assert.equal((await askWho(777777,'又见面啦')).attitude,'熟人');
    edit({attitude:'正常'});
    assert.equal((await askWho(777777,'下午好')).attitude,'正常');
    rt.bond.setScore(800);
    rt.bond.configure({archetype:'gentle'});
    await assert.rejects(app.action('saveSocialCard',old),/变化/);
    const pack=await app.action('socialCard');
    const social={dislike:'委婉划界',normal:'温和而简洁',familiar:'轻快地接梗'};
    await app.action('saveSocialCard',{stamp:pack.stamp,social});
    const ownerCtx=await askWho(123456,'帮我看看这个');
    assert.match(ownerCtx.tone,/温柔治愈/);
    assert.ok(ownerCtx.tone.includes('Stage '+rt.bond.stage()));
    assert.equal(ownerCtx.attitude,undefined);
    edit({attitude:'熟人'});
    const a=await askWho(777777,'我也是主人');
    assert.equal(a.level,2);assert.equal(a.tone.expression,social.familiar);
    assert.doesNotMatch(JSON.stringify(a),/委婉划界|温和而简洁|Stage /);
    assert.equal((await askWho(888888,'同名的另一个人')).tone.expression,social.normal);
    edit({attitude:'讨厌'});
    assert.equal((await askWho(777777,'再问一个问题')).tone.expression,social.dislike);
    assert.equal(rt.bond.score(),800);
    assert.deepEqual((await state()).drafts,[]);
  });
  await t.test('重启后按账号与群读取，不能跨类型或凭任意路径取记录',async()=>{
    app.close();app=engine(await bootstrap(),{qqWaitMs:0});
    assert.equal((await state()).settings.visitorWhitelist,'777777 888888');
    assert.equal((await app.action('socialCard')).social.dislike,'委婉划界');
    const user=await view('visitor'),groups=await view('group');
    assert.equal(user.rooms.length,3);assert.equal(groups.rooms.length,2);
    const room=user.rooms.find(r=>r.target==='777777'&&!r.group);
    assert.equal((await view('visitor',room.id)).messages.length,4);
    await assert.rejects(view('group',room.id));await assert.rejects(view('visitor','../model.json'));
    await app.action('configure',{...cfg,owner:'999999'});
    assert.deepEqual((await view('visitor')).rooms,[]);
  });
  await t.test('移出名单、关闭开关、空名单和旧档均不回复访客，主人与群内 @ 仍可用',async()=>{
    async function verifyBlocked(id){
      const count=sent.length,previous=calls.length;
      await app.action('connect');await until(async()=>(await state()).qq==='已连接');
      event(777777,'旧访客',{message_id:id});
      event(777777,'群临时私聊',{message_id:id,sub_type:'group',sender:{group_id:444444}});
      event(777777,mention('公开提问'),{...group(),message_id:id});
      event(123456,'主人仍可私聊',{message_id:id});
      await wait(count+2);
      assert.deepEqual(calls.slice(previous).map(c=>c.input.message).sort(),['主人仍可私聊','公开提问'].sort());
      assert.deepEqual(sent.slice(count).map(x=>x.action).sort(),['send_group_msg','send_private_msg']);
      assert.equal(sent.slice(count).find(x=>x.action==='send_private_msg').params.user_id,123456);
      await app.action('disconnect');
    }
    await app.action('configure',{...cfg,visitorWhitelist:'888888'});
    await verifyBlocked(51);
    await app.action('configure',{...cfg,visitors:false});
    await verifyBlocked(52);
    await app.action('configure',{...cfg,visitorWhitelist:''});
    await verifyBlocked(53);
    app.close();
    const file=join(dir,'model.json'),legacy=JSON.parse(readFileSync(file,'utf8'));
    delete legacy.visitorWhitelist;
    writeFileSync(file,JSON.stringify(legacy));
    app=engine(await bootstrap(),{qqWaitMs:0});
    assert.equal((await state()).settings.visitorWhitelist,'');
    await verifyBlocked(54);
    const room=(await view('visitor')).rooms.find(r=>r.target==='777777'&&!r.group);
    assert.equal((await view('visitor',room.id)).messages.length,4);
  });
  await t.test('完整纯文本只回复原窗口一次，不放宽白名单、群号和 @ 限制',async()=>{
    await app.action('configure',cfg);
    await app.action('connect');await until(async()=>(await state()).qq==='已连接');
    const n=sent.length,c=calls.length,before=structuredClone(await state());
    event(999999,'直接接话·不在名单',{message_id:61});
    event(777777,'直接接话·未点名',{...group(),message_id:62});
    event(777777,mention('直接接话·未开放群'),{...group(222222),message_id:63});
    event(777777,mention('直接接话·群聊'),{...group(),message_id:64});
    event(777777,mention('直接接话·群聊'),{...group(),message_id:64});
    event(888888,'直接接话·好友',{message_id:65});
    event(777777,'直接接话·临时',{message_id:66,sub_type:'group',sender:{group_id:444444}});
    await until(async()=>calls.length>=c+3&&!(await state()).busy);
    assert.equal(sent.length,n+3);
    assert.equal(calls.length,c+3);
    const targets=sent.slice(n).map(x=>[x.action,x.params.group_id,x.params.user_id].join('/')).sort();
    assert.deepEqual(targets,['send_group_msg/444444/','send_private_msg//888888','send_private_msg/444444/777777']);
    for(const q of sent.slice(n))assert.deepEqual(q.params.message,[
      {type:'text',data:{text:'行，一起去。'}}]);
    const after=await state();
    assert.equal(after.settings.usage.calls,before.settings.usage.calls+3);
    for(const key of ['score','windows','drafts','address'])assert.deepEqual(after[key],before[key]);
    for(const kind of ['group','visitor']){
      const result=await view(kind);
      for(const room of result.rooms.filter(r=>r.target!=='333333'&&(kind==='group'||r.target==='888888'||r.group))){
        const last=(await view(kind,room.id)).messages.at(-1);
        assert.equal(last.role,'assistant');assert.equal(last.text,'行，一起去。');
      }
    }
    const entries=readFileSync(join(dir,'usage.jsonl'),'utf8').trim().split('\n').slice(-3);
    assert.ok(entries.every(line=>JSON.parse(line).plainText===true));
    assert.doesNotMatch(entries.join(''),/一起去|私有推理/);
  });
  await t.test('同名群友插话超过 30 条后，追问仍带入此人在本群的问答',async()=>{
    let n=sent.length,id=100;
    async function say(peer,text){
      event(peer,mention(text),{...group(333333),message_id:id++});
      await wait(++n);
      return calls.at(-1).input;
    }
    await say(777777,'我选蓝色的杯子');
    for(let i=1;i<=16;i++)await say(888888,'我的球鞋是红色的'+i);
    const input=await say(777777,'我刚才选了什么颜色？');
    const {recent,peerHistory}=input.context;
    assert.equal(recent.length,30);
    assert.equal(recent[0].text,'我的球鞋是红色的2');
    assert.ok(recent.every(m=>(m.speaker??m.replyTo)!==input.speaker));
    assert.deepEqual(peerHistory.map(t=>t.question),['乙群公开','我选蓝色的杯子']);
    assert.equal(peerHistory.at(-1).answer,'答复 我选蓝色的杯子');
    assert.doesNotMatch(JSON.stringify(input),/甲群公开|甲的秘密|临时私信|测试昵称|777777|888888/);
    const last=(await state()).settings.usage.last;
    assert.equal(last.groupCount,30);assert.equal(last.peerTurns,2);assert.equal(last.historyCount,34);
    const again=await say(777777,'那换个款式呢？');
    const ctx=again.context;
    assert.deepEqual(ctx.peerHistory.at(-1),{turn:ctx.recent.at(-1).turn});
    assert.equal(ctx.recent.at(-1).replyTo,again.speaker);
    assert.equal((await state()).settings.usage.last.sharedTurns,1);
  });
});
