import {cleanReply} from './stickers.mjs';
import {artReport} from './art-voice.mjs';

// 探针摘要只展示最近 50 条。总存档超限时优先淘汰多余摘要。
export function trimDialogue(messages){
  if(messages.length<=300)return;
  let probes=messages.filter(m=>m.role==='probe').length;
  while(messages.length>300){
    const index=probes>50?messages.findIndex(m=>m.role==='probe'):0;
    if(messages[index].role==='probe')probes--;
    messages.splice(index,1);
  }
}

// 只接收已经按主人和渠道隔离的记录。旧版没有 turnId，只认相邻的普通问答。
export function conversation(rows,probe=false,limit=probe?24:80,now=Date.now()){
  const recent=[];
  let lastInbound='none';
  let inbound,exchange,sent,proactive;
  const minutes=at=>Number.isFinite(at)&&at>0&&at<=now?Math.floor((now-at)/60000):null;
  for(let i=0;i<rows.length;i++){
    const m=rows[i],next=rows[i+1];
    if(m.role==='user'){
      const paired=!m.failed&&next?.role==='assistant'&&!next.failed&&next.channel===m.channel&&
        m.turnId===next.turnId;
      lastInbound=paired?'answered':m.failed?'failed_or_unconfirmed':'unknown';
      if(!paired)continue;
      inbound=m.at;
      exchange=sent=next.at;
      // 旧版程序直接发出的创作通知不作为角色说话示范。存档和最后联系时间不变。
      if(artReport(next.text))continue;
      if(!probe)recent.push(m);
      recent.push(next);
      i++;
    }else if(m.role==='assistant'&&!m.failed&&m.channel.endsWith('主动')){
      proactive=sent=m.at;
      recent.push(m);
    }
  }
  // 探针无补发权限，只给它看已经发出的内容，避免把历史问题当新来信。
  const start=Math.max(0,recent.length-limit);
  const split=start>0&&recent[start-1].role==='user';
  return {
    recent:recent.slice(start+Number(split)).map(({role,text,at,visual})=>({
      role,text:role==='assistant'?cleanReply(text):text,visual:visual?.startsWith('试穿原图已就绪')?undefined:visual,at:new Date(at).toLocaleString('zh-CN')
    })),
    ...(probe?{replyState:{lastInbound,pending:0,allowRetry:false},
      contactTime:{exchangeMin:minutes(exchange),ownerMin:minutes(inbound),sentMin:minutes(sent),
        proactiveMin:minutes(proactive),unanswered:minutes(proactive)!==null&&sent===proactive&&
          (exchange===undefined||proactive>exchange)}}:{})
  };
}

const normalized=text=>text.normalize('NFKC').toLowerCase().replace(/\[表情\s*[:：]?[^\]]*\]/gu,'').replace(/[\s\p{P}\p{S}]/gu,'');
export function blockProbe(rows,out,packet,now=Date.now()){
  if(out.replyTo!=null&&out.replyTo!==''||out.intent!==(packet.event?'event':'new_topic')||
    (packet.event&&out.eventId!==packet.event.id))return '未确认新话题或新事件，已阻止补答';
  const reply=normalized(out.reply);
  if(rows.some(m=>m.role==='assistant'&&!m.failed&&now-m.at<86400000&&
    (reply?normalized(m.text)===reply:m.text.trim()===out.reply.trim())))return '近一天已发过相同内容';
  return '';
}
