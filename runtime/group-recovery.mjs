import {DatabaseSync} from 'node:sqlite';

// 仅核对本次在线期间已发布的群消息 ID。正文仍向当前 QQ 连接按 ID 读取，核对账号、群和发言人。
export function groupRecovery({file,groups,account,read,receive,report,now=Date.now,interval=2000}){
  if(!file||!groups?.length)return;
  const from=Math.floor(now()/1000)+1;
  const observed=new Map();
  let db,query,timer,busy=false,closed=false;
  try{
    db=new DatabaseSync(file,{readOnly:true,timeout:50});
    // 优先按时间范围读取，避免每次都扫描整群历史。
    const index=db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND tbl_name='messages' AND name='messages_time'").get()?' INDEXED BY messages_time':'';
    query=db.prepare("SELECT message_id,peer,sender_uin,time FROM messages"+index+" WHERE scene='group' AND peer IN ("+
      groups.map(()=>'?').join(',')+") AND self=0 AND delivery=1 AND stub=0 AND time BETWEEN ? AND ? ORDER BY time,sequence LIMIT 500");
  }catch{
    db?.close();report('群消息核对未启用，请检查 NeroNet 本机索引。实时接收仍在工作。');return;
  }
  const key=(g,id)=>g+'/'+id;
  function observe(msg){
    if(msg.message_type==='group'&&msg.message_id!=null&&groups.includes(String(msg.group_id)))
      observed.set(key(msg.group_id,msg.message_id),now());
  }
  async function poll(){
    if(closed||busy)return;
    busy=true;
    try{
      const t=now(),sec=Math.floor(t/1000);
      for(const [k,at] of observed)if(t-at>30000)observed.delete(k);
      const rows=query.all(...groups,Math.max(from,sec-14),sec-2);
      let count=0;
      for(const row of rows){
        const k=key(row.peer,row.message_id);
        if(closed||count>=12)return;
        if(observed.has(k)||row.sender_uin===account)continue;
        count++;
        let m;
        try{m=await read(row.message_id)}catch{continue}
        if(closed||observed.has(k)||Math.floor(now()/1000)-row.time>15)continue;
        if(!m||m.neronet_backfill||m.message_type!=='group'||String(m.group_id)!==row.peer||
          String(m.user_id)!==row.sender_uin||Number(m.time)!==row.time||Number(m.message_id)!==row.message_id||
          m.self_id!=null&&String(m.self_id)!==account||m.post_type&&m.post_type!=='message')continue;
        observe(m);
        receive({...m,self_id:account,post_type:'message'});
      }
    }catch(err){
      // NeroNet 正在写库时，留到下次核对。
      if([5,6].includes(err?.errcode&255))return;
      close();
      report('群消息核对异常，实时接收仍在工作。');
    }finally{busy=false}
  }
  function close(){
    if(closed)return;
    closed=true;clearInterval(timer);db.close();
  }
  if(interval)timer=setInterval(poll,interval).unref();
  return {observe,close,poll,get active(){return !closed}};
}
