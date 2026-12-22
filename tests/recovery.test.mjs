import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {recognizeRecords} from '../runtime/voice-input.mjs';
import {wavFromPcm} from '../companion-gate/host/voice.js';
import {groupRecovery} from '../runtime/group-recovery.mjs';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-recovery-'));
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const {onebot}=await import('../runtime/onebot.mjs');
const group='444444',account='555555';
const frame=(message_id,time,text='再说一遍')=>({message_type:'group',sub_type:'normal',time,message_id,user_id:777777,group_id:444444,
  message:[{type:'at',data:{qq:account}},{type:'text',data:{text}}]});
function fixture(t){
  const file=join(process.env.SOUL_TEST_DIR,crypto.randomUUID()+'.sqlite');
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE messages(message_id INTEGER,peer TEXT,sender_uin TEXT,time INTEGER,scene TEXT,self INTEGER,delivery INTEGER,stub INTEGER,sequence INTEGER)');
  t.after(()=>db.close());
  return {file,add:(id,time,peer=group,self=0,published=1)=>db.prepare("INSERT INTO messages VALUES (?,?,'777777',?,'group',?,?,0,?)").run(id,peer,time,self,published,id)};
}

test('群消息核对仅处理同一连接的新消息，排除实时、旧消息、补发、其他群、错人和自身',async t=>{
  const {file,add}=fixture(t),seen=[],get=[];
  let now=100000;
  const rec=groupRecovery({file,groups:[group],account,interval:0,now:()=>now,report:assert.fail,
    async read(id){
      get.push(id);
      return {...frame(id,101),...({5:{user_id:666666},6:{neronet_backfill:true},7:{self_id:111111}}[id])};
    },receive:m=>seen.push(m.message_id)});
  t.after(()=>rec.close());
  add(1,100);add(2,101,'222222');add(3,101,group,1);add(4,101,group,0,2);
  for(const id of [5,6,7,8,9])add(id,101);
  rec.observe(frame(8,101));
  now=102000;await rec.poll();assert.deepEqual(seen,[]);
  now=103000;await rec.poll();await rec.poll();
  assert.deepEqual(seen,[9]);assert.ok(get.every(id=>[5,6,7,9].includes(id)));
  add(10,120);now=124000;rec.close();await rec.poll();assert.deepEqual(seen,[9]);
});

test('同一 WS 连续点名、漏收补齐、迟到原帧、单独 @ 与补发，不重连不重发',async t=>{
  await bootstrap();
  const {file,add}=fixture(t);
  process.env.SOUL_GROUP_INDEX=file;
  const srv=new WebSocketServer({host:'127.0.0.1',port:0});await once(srv,'listening');
  let socket,connections=0;
  const sent=[],errors=[],reads=[];
  const qq=onebot(async(text,ws,event)=>event.reply(text),err=>errors.push(err),{waitMs:18});
  t.after(()=>{qq.disconnect();srv.close();delete process.env.SOUL_GROUP_INDEX});
  let ts;
  srv.on('connection',s=>{
    socket=s;connections++;
    s.on('message',raw=>{
      const {action,params,echo}=JSON.parse(raw);
      let data=action==='get_login_info'?{user_id:555555}:{online:true};
      if(action==='send_group_msg'){sent.push(params.message[0].data.text);data={message_id:100+sent.length}}
      if(action==='get_msg'){reads.push(params.message_id);data=frame(params.message_id,ts,'中间这条漏了')}
      s.send(JSON.stringify({echo,data,retcode:0}));
    });
  });
  const wait=async fn=>{for(let i=0;i<400;i++){if(fn())return;await delay(20)}assert.fail('等待超时 '+errors.join(' '))};
  qq.connect({url:'ws://127.0.0.1:'+srv.address().port,owner:'123456',groups:[group]});
  await wait(()=>qq.status()==='已连接');
  assert.ok(qq.diagnostics().groupRecovery);
  const send=(id,text,extra)=>socket.send(JSON.stringify({post_type:'message',self_id:555555,...frame(id,ts,text),...extra}));
  ts=Math.floor(Date.now()/1000);
  send(11);await wait(()=>sent.length===1);
  send(12);await wait(()=>sent.length===2);
  ts++;add(13,ts);add(14,ts);send(14,'不要重播',{neronet_backfill:true});
  await wait(()=>sent.length===3);
  send(13,'迟到的重复消息');send(15,'');await wait(()=>sent.length===4);
  await delay(100);
  assert.deepEqual(sent,['再说一遍','再说一遍','中间这条漏了','[单独 @ 了你]']);
  assert.deepEqual(reads,[13]);assert.equal(connections,1);assert.deepEqual(errors,[]);
  assert.equal(qq.diagnostics().groupLog.filter(r=>r.recovered&&r.status==='已回复').length,1);
});

test('QQ 转写失败或空白时取 WAV 批量离线识别，不多传音频，不使用外部 URL',async()=>{
  const files=[],audio=wavFromPcm(Buffer.alloc(48000,5)).toString('base64');
  const records=['one.amr','two.amr','three.amr','http://127.0.0.1/x','../x','bad.amr'].map((file,i)=>({file,message_id:i,marker:String(i)}));
  const call=async(action,p)=>{
    if(action==='fetch_ptt_text'){
      if(p.message_id===0)return {text:'第一段'};
      if(p.message_id===1)return {text:' '};
      throw Error('code 9');
    }
    assert.equal(action,'get_record');assert.equal(p.out_format,'wav');files.push(p.file);
    return {base64:p.file==='bad.amr'?'aGVsbG8=':audio};
  };
  const rows=await recognizeRecords(records,call,async waves=>{
    assert.deepEqual(waves,[audio,audio]);return ['第二段','第三段'];
  });
  assert.deepEqual(files,['two.amr','three.amr','bad.amr']);
  assert.deepEqual(rows.map(x=>x.line),['第一段','第二段','第三段','','','']);
  assert.deepEqual(rows.slice(0,3).map(x=>x.source),['QQ','本机 Whisper','本机 Whisper']);
  assert.doesNotMatch(JSON.stringify(rows),/base64|amr|RIFF/);
  assert.equal((await recognizeRecords([records[1]],call,null))[0].line,'');
});
