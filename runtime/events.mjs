export const followRule='可附 followUps 数组，每项为 {"date":"YYYY-MM-DD","time":"HH:MM","title":"具体行动","description":"动机和下一步"}。时间不定填空字符串。仅提议角色自己的行动，不替用户承诺，不重复已有安排，无合适事项返回空数组。';
export function followUps(rows=[],from,to,max){
  if(!Array.isArray(rows)||rows.length>max)throw Error('后续事件最多 '+max+' 项');
  const seen=new Set();
  return rows.map(r=>{
    const {date,time='',title,description=''}=r??{};
    if(typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||date<from||date>to||
      !Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||
      typeof time!=='string'||time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||
      typeof title!=='string'||!title.trim()||title.length>120||typeof description!=='string'||description.length>500)
      throw Error('请检查后续事件日期（'+from+' 至 '+to+'）、时间、标题和说明');
    const key=date+title.trim();
    if(seen.has(key))throw Error('后续事件重复');
    seen.add(key);
    return {date,time,title:title.trim(),description:description.trim()};
  });
}
const instant=(d,t)=>Date.parse(d+'T'+t+':00Z');
export function checkStories(date,stories,tasks){
  for(const s of stories){
    if(s.taskId!==undefined&&!tasks.some(t=>t.id===s.taskId&&t.date===date&&t.status==='open'))
      throw Error(date+' 关联事件已取消、已结束、改期或不存在，请调整故事');
    if(s.taskId)s.taskTime=tasks.find(t=>t.id===s.taskId).time;
    else delete s.taskTime;
    for(const t of tasks){
      if(t.status!=='open'||!t.time||t.id===s.taskId)continue;
      if(Math.abs(instant(date,s.time)-instant(t.date,t.time))<=30*60000)
        throw Error(date+' '+s.time+' 与「'+t.title+'」'+t.date+' '+t.time+' 冲突，请错开 30 分钟以上或用 taskId 关联同日事件 '+t.id);
    }
  }
}
export function agenda(rt,start,end){
  return rt.calendar.read({view:'range',start,end}).days.map(({date,tasks,plans})=>({
    date,tasks:tasks.filter(t=>t.status==='open').map(t=>({...t,source:t.source??'user'})),plans
  })).filter(d=>d.tasks.length||d.plans.length);
}
