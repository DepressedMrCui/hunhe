import {isMilestone,inWindow} from './milestones.mjs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {read} from './bootstrap.mjs';
import {checkTrigger,asEvent} from './feedback.mjs';
import {atomicWriteJson as save} from '../companion-gate/host/ag-paths.js';

const minute=60000;
const defaults={gap:60,life:2,career:1,help:1};
const digest=text=>createHash('sha256').update(text).digest('hex').slice(0,20);
export const eventRule=' events 是未讲的日常好坏事，careerEvents 是未讲的职业节点和到时目标。日历、月记和近期对话只作背景，不能重复报喜、诉苦或追问。只在自然时分享一件，必须同时返回对应的 eventId，未提则留空。目标没有结果，不能宣称成功或失败。milestone 是正在尝试的阶段任务，可说具体难处、取舍或请对方出主意，也能自己做。不要播报任务名、进度或安排。仅在 contact.canHelp 为真且确实需要建议时，附 help（至多120字的可拒绝问题），关联本轮 eventId。求助问题由程序附在末尾，不写入 reply、task 或记忆。不得将未回应或拒绝当作失约、扣分依据。';
export const chatRule=' 优先回应当前消息，可以在 reply 中顺势提到候选事件并返回 eventId。用户主动说起候选也算已聊。若用户明确回应或拒绝 contact.pending 的问题，可附 helpResponse={"id":"原求助id","status":"answered或declined"}，换话题不算回答。';

export function candidates(now,stories,tasks,nodes){
  const byId=new Map(tasks.map(t=>[t.id,t]));
  const list=[];
  for(const s of stories){
    if(!['好的','坏的'].includes(s.kind)||s.time>now.time||s.elapsedMin>120)continue;
    const goal=byId.get(s.taskId);
    if(goal?.status==='done'&&goal.resultKind)continue;
    const lane=goal?.source==='career'?'career':'life';
    list.push({id:'s-'+now.date+'-'+digest(s.id),lane,kind:s.kind,tag:s.tag,time:s.time,text:s.text,
      ...(goal?{goal:goal.title,taskId:goal.id}:{})});
  }
  for(const t of tasks){
    if(t.source!=='career'||t.date!==now.date||t.time>now.time)continue;
    if(t.status==='done'&&t.resultKind&&t.outcome){
      list.push({id:'o-'+t.id,lane:'career',kind:t.resultKind,tag:t.title,time:t.time,
        text:t.outcome.slice(0,180),taskId:t.id});
    }
    if(t.status!=='open'||isMilestone(t)&&!inWindow(now,t,tasks))continue;
    if(list.some(e=>e.taskId===t.id))continue;
    list.push({id:'g-'+t.id,lane:'career',kind:'目标',tag:t.title,time:t.time,...(isMilestone(t)?{milestone:true}:{}),
      text:(t.description||t.title).slice(0,180),taskId:t.id});
  }
  return [...nodes,...list];
}

export function outreach(dir,now=Date.now,listTasks=()=>[],owner=()=>''){
  const path=join(dir,'outreach.json');
  const state=read(path,{settings:defaults,history:[],last:0,unanswered:0});
  state.feedback??=[];
  const store=()=>save(path,state);
  function scheduled(date,time){
    const waiting=state.feedback.filter(f=>!f.told&&f.owner===owner());
    if(!waiting.length)return [];
    const tasks=new Map(waiting.some(f=>f.taskId)?listTasks().map(t=>[t.id,t]):[]);
    return waiting.map(row=>({row,...checkTrigger(row,date,time,tasks)}));
  }
  function reminders(date,time){
    return scheduled(date,time).map(({row,...trigger})=>({id:row.id,question:row.question,...trigger}));
  }
  function cancel(id){
    const i=state.feedback.findIndex(f=>f.id===id&&!f.told&&f.owner===owner());
    if(i<0)throw Error('回访已处理或不存在');
    state.feedback.splice(i,1);store();
  }
  function evidence(month){
    return state.feedback.filter(f=>f.owner===owner()&&f.told?.startsWith(month+'-')).map(f=>({
      id:f.id,date:f.told,kind:'生活',focus:f.tag,source:'求助回访',
      text:'对方建议「'+f.advice.slice(0,90)+'」。'+f.reply.slice(0,140)+' 原因：'+f.reason.slice(0,80),
      outcome:f.lane==='career'?(f.result==='success'?'工作成果':'工作受挫'):undefined
    }));
  }
  function configure(input){
    const next={};
    for(const [key,max] of Object.entries({gap:1440,life:12,career:12,help:6})){
      const n=input[key];
      if(!Number.isInteger(n)||n<(key==='gap'?1:0)||n>max)throw Error('共享间隔为 1–1440 分钟，两类主动分享各 0–12 次，求助 0–6 次，请填整数');
      next[key]=n;
    }
    state.settings=next;store();
  }
  function status(date){
    const today=state.history.filter(x=>x.date===date);
    const used={life:0,career:0,help:0};
    for(const x of today){
      if(x.active&&x.lane)used[x.lane]++;
      if(x.question)used.help++;
    }
    const open=state.history.find(x=>x.status==='pending'&&(x.owner===undefined||x.owner===owner())&&now()-x.at<1440*minute);
    const pending=open?{id:open.id,question:open.question,topic:open.tag,background:open.background}:null;
    const remainingMs=Math.max(0,state.last?state.last+state.settings.gap*minute-now():0,
      state.unanswered?state.unanswered+120*minute-now():0);
    return {settings:state.settings,used,pending,remainingMs,canHelp:!pending&&used.help<state.settings.help,
      history:state.history.slice(0,8).map(x=>x.status==='pending'&&now()-x.at>=1440*minute?{...x,status:'expired'}:x)};
  }
  function offer(date,rows,active,told=[],time='00:00'){
    const {settings,used,canHelp,pending,remainingMs}=status(date);
    const seen=new Set([...state.history.map(x=>x.id),...told]);
    const waiting=scheduled(date,time);
    const due=waiting.filter(x=>x.due).map(x=>asEvent(x.row));
    const trying=waiting.filter(x=>!x.due&&!x.blocked).slice(-4)
      .map(({row})=>({question:row.question,advice:row.advice}));
    const reserved=new Set(due.map(e=>e.taskId).filter(Boolean));
    rows=[...due,...rows.filter(e=>!reserved.has(e.taskId)||!['g-','o-'].includes(e.id.slice(0,2)))];
    const pick=lane=>rows.filter(e=>e.lane===lane&&!seen.has(e.id)&&
      !(e.taskId&&state.history.some(x=>x.taskId===e.taskId&&(e.kind==='目标'||e.id.startsWith('o-')&&x.kind!=='目标')))&&
      (!active||(!remainingMs&&used[lane]<settings[lane]))).slice(0,5);
    const events=pick('life'),careerEvents=pick('career');
    return {events,careerEvents,contact:{canHelp:canHelp&&[...events,...careerEvents].some(e=>!e.feedback),
      ...(trying.length?{trying}:{}),...(active?{}:{pending})}};
  }
  function resolve(id,statusText){
    const row=state.history.find(x=>x.id===id&&x.status==='pending'&&now()-x.at<1440*minute);
    if(!row||!['answered','declined','closed'].includes(statusText))return false;
    row.status=statusText;store();return true;
  }
  function prepare(ctx,out,active,latest,composed=false){
    const offered=[...ctx.events,...ctx.careerEvents];
    // 没标 ID 时，只对原文完整出现的唯一长事件作兜底，不猜测短词或相近语义。
    const literal=offered.filter(x=>x.text.length>=12&&out.reply.includes(x.text));
    const selected=out.eventId?offered.find(x=>x.id===out.eventId):literal.length===1?literal[0]:null;
    const event=selected&&[...latest.events,...latest.careerEvents].find(x=>x.id===selected.id&&JSON.stringify(x)===JSON.stringify(selected));
    const question=!event?.feedback&&typeof out.help==='string'?out.help.trim():'';
    const help=question&&question.length<=120&&event&&ctx.contact.canHelp&&latest.contact.canHelp?question:'';
    const base=out.reply.trim();
    const reply=base+(!composed&&event?.feedback&&!base.includes(event.text)?'\n'+event.text:'')+(help?'\n'+help:'');
    if(active&&(status(ctx.date).remainingMs||(out.eventId||literal.length)&&!event||out.help&&!help||
      state.history.some(x=>x.replyHash===digest(reply)&&now()-x.at<1440*minute)))return null;
    return {event,help,reply};
  }
  // 在本地展示或 QQ 确认发送成功后再写。等待、失败、静默都不消耗名额。
  function delivered(date,{event,help,reply,feedback},active,response){
    const at=now();
    if(!active){
      state.unanswered=0;
      const open=state.history.find(x=>x.id===response?.id&&x.status==='pending'&&at-x.at<1440*minute);
      if(open&&['answered','declined'].includes(response.status)){
        open.status=response.status;
        if(response.status==='answered'&&feedback?.helpId===open.id){
          state.feedback.push({...feedback,question:open.question,lane:open.lane,tag:open.tag||'求助回访'});
        }
      }
    }
    if(active||event){
      if(event?.feedback){
        const row=state.feedback.find(f=>f.id===event.id);
        if(row)row.told=date;
      }
      state.last=at;
      if(active)state.unanswered=at;
      state.history.unshift({at,date,active,id:event?.id,lane:event?.lane,taskId:event?.taskId,
        kind:event?.kind,tag:event?.tag,replyHash:digest(reply),...(help?{question:help,background:event.text,owner:owner(),status:'pending'}:{})});
      state.history=state.history.slice(0,500);
    }
    store();
  }
  return {configure,status,offer,resolve,prepare,delivered,reminders,cancel,evidence};
}
