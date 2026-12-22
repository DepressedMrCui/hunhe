// 排期层仅产出候选。审核之后以日历里的职业任务为唯一事实来源。
export const milestoneOrigin='日程里程碑';
export const milestoneRule=' 从人格、trajectory.background 中的起点和理想、当前主业与已批准的 plan 推导可核对的小目标，学业、修行也算。没有成长方向不硬编。首月首周优先给第一个互动机会，整段31天建议3–4个，按准备、尝试、应用、复盘推进。参考排期范围 range、已排或待审 reserved，跨批次和月份也要相隔至少4个日期，任意31天最多4个。每个合适日期可在日期对象内附 milestone={"time":"14:30","title":"尝试独立校对旧图","description":"两套比例尺冲突，比较两条航线的误差，可与对方商量先查哪处"}，标题不超60字，说明不超180字。写具体障碍、可尝试的行动及可讨论的选择，不写结果、不要求对方参与。不适合的日期省略 milestone。当地06:30到23:30之前，在专业学习、练习、工作或复盘活动内留出至少15分钟，避开恢复日、睡眠、用餐、通勤、正式考试、危险或不能分心的活动。与定时待办和随机故事相隔超过30分钟，已有职业任务不重复排。';

const minutes=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
const serial=d=>Date.parse(d+'T00:00:00Z')/86400000;
const blocked=/睡觉|睡眠|入睡|睡前|夜眠|午睡|午休|休息|休整|补觉|小憩|赖床|放空|洗漱|洗澡|洗浴|沐浴|早餐|午餐|晚餐|早饭|午饭|晚饭|用餐|吃饭|进餐|通勤|乘车|乘地铁|乘轻轨|开车|驾驶|赶路|返程|返家|回家|出发|撤离|考试|正式测验|考场|实操考|笔试|正式考核|答辩|抢救|急救|作战|战斗|危险|警戒/u;
const active=t=>t.status==='open'||t.status==='done';
const distance=(a,b)=>Math.abs((serial(a.date)-serial(b.date))*1440+minutes(a.time)-minutes(b.time));
export function slot(day,time){
  if(!day||day.dayType?.load==='rest'||typeof time!=='string'||!/^\d\d:\d\d$/.test(time)||time<'06:30'||time>'23:15')return;
  const item=day.items.find(i=>i.start<=time&&time<i.end);
  if(!item||blocked.test(item.activity)||minutes(item.end)-minutes(time)<15)return;
  return item;
}
export function isMilestone(t){
  return t.source==='career'&&t.origin===milestoneOrigin;
}
export function inWindow(now,t,tasks){
  const item=slot(now.day,t.time);
  return !!item&&now.time>=t.time&&now.time<item.end&&now.time<'23:30'&&
    minutes(now.time)-minutes(t.time)<90&&
    !tasks.some(x=>x.id!==t.id&&x.status==='open'&&x.time&&distance(now,x)<=30)&&
    !(now.day.stories??[]).some(s=>Math.abs(minutes(now.time)-minutes(s.time))<=30);
}
export function proposals(rows,days,tasks,now){
  const result=[],calendar=tasks.filter(active);
  const occupied=calendar.filter(t=>t.source==='career');
  for(const row of rows){
    if(row.milestone===undefined)continue;
    const {date,milestone:m}=row;
    const fail=msg=>{throw Error(date+' 职业里程碑'+msg)};
    if(!m||typeof m!=='object'||Object.keys(m).some(k=>!['title','time','description'].includes(k))||
      typeof m.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(m.time)||
      [m.title,m.description].some((v,i)=>typeof v!=='string'||!v.trim()||v.length>(i?180:60)||/[\r\n]/.test(v)))
      fail('仅接受 time、title（1–60字）、description（1–180字）');
    const task={date,time:m.time,title:m.title.trim(),description:m.description.trim()};
    if(occupied.some(x=>x.date===date&&x.time===task.time&&x.title===task.title))continue;
    if(date<now.date||date===now.date&&task.time<=now.time)fail('不能安排在过去');
    if(!slot(days[date],task.time))fail('请选白天或晚间可交流的专业活动，至少留15分钟，避开休息、用餐、通勤和考试');
    if(calendar.some(x=>x.time&&distance(task,x)<=30)||
      (days[date].stories??[]).some(s=>Math.abs(minutes(task.time)-minutes(s.time))<=30))
      fail('与定时待办或故事冲突，请错开30分钟以上');
    const d=serial(date),near=occupied.map(t=>serial(t.date)).filter(n=>Math.abs(n-d)<=30);
    if(near.some(n=>Math.abs(n-d)<4))fail('与已有职业任务至少相隔4天');
    if([d,...near].some(start=>start<=d&&near.filter(n=>n>=start&&n<start+31).length>=4))
      fail('任意连续31天最多4个');
    occupied.push(task);result.push(task);
  }
  return result;
}
export function pendingTasks(drafts){
  return drafts.filter(d=>typeof d.value?.date==='string'&&typeof d.value?.time==='string'&&d.source==='career'&&d.origin===milestoneOrigin&&d.kind==='task')
    .map(d=>({...d.value,status:'open',source:'career',origin:milestoneOrigin}));
}
