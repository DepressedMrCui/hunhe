import {randomUUID} from 'node:crypto';

export const feedbackRule=' 当且仅当用户本轮对 contact.pending 提供具体建议并且角色决定尝试，令 helpResponse.status 为 answered，在 helpResponse 内增加 feedback={"advice":"本轮用户建议原文连续片段","result":"success 或 failure 二选一","reason":"结合当下能力、条件和建议可行性判定的具体原因","reply":"到时角色亲口说的简短反馈，回扣用户建议、实际尝试和结果","date":"YYYY-MM-DD","time":"HH:MM"}。成败现在一次判定，不能保证成功或归咎用户。选择未来合理时间，或用 taskId 替换 date 和 time，指向 calendar 中有关联的未来待办，未定时间的待办在完成时触发。延后话术不要用今天昨天等相对日期、催促或提出新求助。feedback 是保密字段，本轮顶层 reply 只回应建议，不得预告结果、原因或安排，不要将预判记入 memory、task、trajectory、tone。婉拒、闲聊、不采用时不生成反馈。';
export const readyRule=' 带 feedback 标记的候选是到期的求助回访。适合顺带说时仅在 eventId 选择它，程序会把已写好的 text 接在 reply 之后。不要在 reply 复述，不另编结果，不再求助。不合适则留待下次。';
export const tryingRule=' contact.trying 中的建议准备尝试或正在尝试，结果尚未知。不要编造进展、重复求助或提前宣布成败。';

function clean(value,max){
  return typeof value==='string'&&value.trim()&&value.trim().length<=max?value.trim():null;
}
const stamp=(date,time)=>date+' '+time;
const validTime=(date,time)=>typeof date==='string'&&/^20\d\d-\d\d-\d\d$/.test(date)&&
  Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date&&
  typeof time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);

// Only model fields checked against this turn's message and visible calendar can become a future event.
export function planFeedback(ctx,response,message,owner=''){
  const pending=ctx.contact.pending;
  if(!pending||response?.id!==pending.id||response.status!=='answered'||!response.feedback)return null;
  const f=response.feedback;
  const advice=clean(f.advice,240),reason=clean(f.reason,160),reply=clean(f.reply,300);
  if(!advice||!message.includes(advice)||!reason||!reply||!['success','failure'].includes(f.result))
    throw Error('回访需要本轮建议原文、成败判定、原因和回访正文');
  const row={id:'f-'+randomUUID(),helpId:pending.id,advice,reason,reply,result:f.result,owner};
  const current=stamp(ctx.date,ctx.time);
  if(f.taskId){
    const task=ctx.calendar.flatMap(d=>d.tasks).find(t=>t.id===f.taskId&&t.status==='open');
    if(!task||f.date||f.time||task.date<ctx.date||task.time&&stamp(task.date,task.time)<=current)
      throw Error('回访只能绑定本轮可见的后续待办，请勿同时指定时间');
    return {...row,taskId:task.id};
  }
  if(!validTime(f.date,f.time)||stamp(f.date,f.time)<=current)throw Error('回访需要有效的未来日期和时间');
  return {...row,date:f.date,time:f.time};
}

// Re-evaluate the linked calendar entry every time. A missed time stays due across midnight and restarts.
export function checkTrigger(row,date,time,tasks){
  if(!row.taskId){
    const label=stamp(row.date,row.time);
    return {label,due:label<=stamp(date,time)};
  }
  const t=tasks.get(row.taskId);
  if(!t||!['open','done'].includes(t.status))return {label:'关联待办已失效',blocked:true,due:false};
  if(t.status==='done'&&t.resultKind&&t.resultKind!==(row.result==='success'?'好的':'坏的'))
    return {label:'实际进展与预判不符',blocked:true,due:false};
  const due=t.time?stamp(t.date,t.time)<=stamp(date,time):t.status==='done'&&t.date<=date;
  return {label:t.title+' · '+stamp(t.date,t.time||'完成时'),due};
}
export function asEvent(row){
  return {id:row.id,feedback:true,lane:row.lane,tag:row.tag,kind:row.result==='success'?'好的':'坏的',
    text:row.reply,advice:row.advice,...(row.taskId?{taskId:row.taskId}:{})};
}
