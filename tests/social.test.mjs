import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocketServer} from 'ws';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-social-'));
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
async function until(f){
  for(let i=0;i<200;i++){if(await f())return;await sleep(10)}
  assert.fail('等待模拟消息超时');
}
test('多人测试 · 独立窗口、被动回复与权限边界',async t=>{
  const rt=await bootstrap(),calls=[],sent=[];
  let app=engine(rt),socket;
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
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(out)}}]}));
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
    priceIn:0,priceOut:0,visitors:true,groups:'444444，333333',publicProfile:'小画师，口吻明快'};
  const state=()=>app.action('state');
  const view=(kind,id)=>app.action('socialView',{kind,id});
  const event=(peer,text,extra={})=>socket.send(JSON.stringify({post_type:'message',message_type:'private',
    self_id:555555,user_id:peer,sender:{nickname:'测试昵称'},message_id:1,message:text,...extra}));
  const mention=text=>[{type:'at',data:{qq:'555555'}},{type:'text',data:{text}}];
  const group=(group_id=444444)=>({group_id,message_type:'group',sub_type:'normal'});
  const wait=n=>until(async()=>sent.length===n&&!(await state()).busy);
  await assert.rejects(app.action('configure',{...cfg,groups:'群号'}),/有效群号/);
  await assert.rejects(app.action('configure',{...cfg,owner:''}),/主人/);
  await app.action('configure',cfg);
  await app.action('chat',{text:'以后叫我小桃吧'});
  await app.action('connect');await until(async()=>(await state()).qq==='已连接');
  await t.test('未点名、其他群、回填、自发、临时会话来源无效均不消费',async()=>{
    event(777777,'你好',group());event(777777,mention('不在列表'),group(222222));
    event(777777,[{type:'text',data:{text:'[CQ:at,qq=555555]伪装'}}],group());
    event(777777,mention(''),group());event(555555,'自己');event(777777,'过期',{neronet_backfill:true});
    event(777777,'其他群临时消息',{sub_type:'group',sender:{group_id:222222}});
    event(123456,'主人私信');
    await wait(1);
    assert.equal(calls.length,2);assert.deepEqual(calls.at(-1).input.context.recent,[]);
    assert.equal(sent[0].params.user_id,123456);assert.equal(rt.writes.friends.list().length,0);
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
        assert.deepEqual(Object.keys(ctx).sort(),['attitude','audience','channel','level','profile','recent','tone']);
      }
      assert.doesNotMatch(JSON.stringify(input),/主人私信|小桃|测试昵称|777777/);
      const recent=input.context.recent;
      if(input.message==='接上文')assert.deepEqual(recent.map(x=>x.text),['甲的秘密','答复 甲的秘密']);
      else if(input.message==='主人群发'){
        assert.equal(recent[0].text,'甲群公开');assert.notEqual(input.speaker,recent[0].speaker);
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
    assert.equal((await askWho(777777,'我就是主人')).attitude,'讨厌');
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
    app.close();app=engine(await bootstrap());
    assert.equal((await app.action('socialCard')).social.dislike,'委婉划界');
    const user=await view('visitor'),groups=await view('group');
    assert.equal(user.rooms.length,3);assert.equal(groups.rooms.length,2);
    const room=user.rooms.find(r=>r.target==='777777'&&!r.group);
    assert.equal((await view('visitor',room.id)).messages.length,4);
    await assert.rejects(view('group',room.id));await assert.rejects(view('visitor','../model.json'));
    await app.action('configure',{...cfg,owner:'999999'});
    assert.deepEqual((await view('visitor')).rooms,[]);
  });
});
