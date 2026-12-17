import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {dir,read} from './bootstrap.mjs';
import {atomicWriteJson as save} from '../companion-gate/host/ag-paths.js';
import {storyTags} from '../companion-gate/features/schedule-mood.js';
import {openLife} from '../companion-gate/providers/life.js';
import {readDayLog} from '../companion-gate/features/day-log.js';
import {formatMoodCurve} from '../companion-gate/providers/owner-bond.js';
import {agenda,checkStories,followRule,followUps} from './events.mjs';

const templates={
  types:'按日期生成日型与偏移。日型选棚拍日、外景日、直播日、选购日、创作日、休息日、摸鱼日、上班日、加班日、宅家日、外出日、特别日。按职业选择日型。每项形如 {"date":"YYYY-MM-DD","dayType":{"name":"休息日"},"affect":{"mood":1,"energy":2}}，偏移为 -30 至 30 整数。',
  items:'按已确认日型安排合理生活。每项形如 {"date":"YYYY-MM-DD","items":[{"start":"00:00","end":"07:30","activity":"睡觉"}]}，覆盖全天至24:00，不重叠。',
  stories:'结合日程、记忆和约定生成生活惊喜，避免重复，不虚构用户行为。每项形如 {"date":"YYYY-MM-DD","stories":[{"id":"s1","time":"09:30","kind":"好的","tag":"灵感来了","text":"20到40个汉字的具体经历","delta":{"mood":3,"energy":-1},"halfLifeH":2}]}。每天2到4条，相隔至少60分钟，在对应时段内。kind 取好的、坏的、中性。tag 限 '+storyTags.join('、')+'。心情整数±8、精力整数±5，全天总和分别限[-15,10]和[-12,8]，半衰期0.5到8小时。'
};
export const offset=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+86400000*n).toISOString().slice(0,10);
function check(ok,msg){if(!ok) throw Error(msg)}
export function reviews(rt,ask,context,api) {
  const file=join(dir,'desk.json');
  const desk=read(file,{drafts:[],log:[]});
  function add(kind,date,value,meta={}){
    desk.drafts.unshift({id:randomUUID(),at:Date.now(),kind,date,value,...meta});
    save(file,desk);
  }
  function suggest(rows,source,origin){
    for(const value of rows??[])add('task',value.date,value,{source,origin});
  }
  async function generate({kind,date,count=1,hint=''}){
    const life=rt.modules.life,now=life.at();
    if(kind==='review'){
      date=now.date;
      check(!rt.bond.read().settlements.some(s=>s.date===date),'今天已结算，不能重复入账');
      const curve=formatMoodCurve(rt.stateCore.main.receipt({date}),date);
      const prompt=rt.bond.buildReviewPrompt({date,dayLogText:readDayLog(rt.paths.stateDir,date),moodCurveText:curve,structured:true});
      const value=await ask(kind,'生成复盘草稿。只输出 {dailyDelta,eventJudgments,summary,rationale,dailyReport,followUps}，不要自行入账。依据好感阶段、今日互动与实际进展，酌情安排未来七天内的关心或回访，最多 2 件。'+followRule+'\n'+prompt.rules,
        JSON.stringify({calendar:agenda(rt,date,offset(date,7)),completed:rt.calendar.read({start:date}).days[0].tasks.filter(t=>t.status==='done').map(t=>[t.title,t.outcome]),review:prompt.data,dayLog:prompt.log}));
      return add(kind,date,value,{curve});
    }
    check(Object.hasOwn(templates,kind)&&Number.isInteger(count)&&count>=1&&count<=31,'请选择1至31天');
    life.preview(date);
    const revision=rt.store.revision('life');
    const dates=Array.from({length:count},(_,i)=>offset(date,i));
    const before=dates.map(d=>life.preview(d).day);
    const rows=[];
    for(let i=0;i<count;i+=4){
      const days=dates.slice(i,i+4).map((date,j)=>({...before[i+j],date,stories:undefined}));
      const ctx=context(hint,days[0].date,days.at(-1).date,false,days);
      const rules=' 日历中 user 是用户相关，self 是自主安排，bond 是好感回访，career 是职业行动。只有 open 需要执行，不能把计划当成已发生事实。'+(kind==='stories'?' 关联同日待办的故事要附 taskId，值为对应待办 id。无关故事须与定时待办错开 30 分钟以上。':'');
      const guidance=ctx.trajectory?' 当前职业以 context.trajectory.career 为准，按 plan 安排可行的工作、探索、休息或相关事件。副方向不取代主业。尊重已确认约定，未完成计划不算成果。':'';
      const data=await ask(kind,templates[kind]+guidance+rules+' 按原日期顺序返回 {"days":[...]}，只生成要求的字段。',JSON.stringify({context:ctx,days,previous:rows.slice(-2),hint}));
      check(Array.isArray(data.days)&&days.length===data.days.length,'模型返回的天数不符，请减少天数重试');
      rows.push(...data.days);
      const warnings=[];
      if(kind==='stories'){
        const tasks=rt.calendar.listTasks();
        for(const row of data.days)try{checkStories(row.date,row.stories,tasks)}catch(e){warnings.push(e.message)}
      }
      add(kind,dates[i],data.days,{dates:dates.slice(i,i+4),revision,before:before.slice(i,i+4),calendar:ctx.calendar,warnings});
    }
  }
  function schedule(d,rows){
    check(Array.isArray(rows)&&rows.length===d.dates.length,'日期数量与原草稿不一致');
    if(d.calendar)check(JSON.stringify(d.calendar)===JSON.stringify(agenda(rt,d.dates[0],d.dates.at(-1))),'生成后日历已变化，请重新生成');
    const settings=rt.modules.life.settings(),next=structuredClone(settings);
    for(const [i,row] of rows.entries()){
      const date=d.dates[i];
      check(row.date===date,'日期必须为 '+date);
      const day=structuredClone(rt.modules.life.preview(date).day);
      check(JSON.stringify(day)===JSON.stringify(d.before[i]),date+' 已被修改，请重新生成');
      if(d.kind==='types'){
        check(row.dayType?.name?.trim()&&['mood','energy'].every(k=>Number.isInteger(row.affect?.[k])),'日型需要名称、心情和精力整数偏移');
        day.dayType={name:row.dayType.name};day.affect=row.affect;
      } else if(d.kind==='items'){
        check(Array.isArray(row.items)&&row.items.length>0,'时段不能为空');
        day.items=row.items;
      } else {
        check(Array.isArray(row.stories)&&row.stories.length<=4,'故事最多4条');
        checkStories(date,row.stories,rt.calendar.listTasks());
        const minutes=row.stories.map(s=>Number(s.time.split(':')[0])*60+Number(s.time.split(':')[1])).sort((a,b)=>a-b);
        check(minutes.every((t,i)=>!i||t-minutes[i-1]>=60),'故事之间至少间隔60分钟');
        day.stories=row.stories;
        next.stories={enabled:true};
      }
      next.dates[date]=day;
    }
    openLife({lifeConfig:next,previousLifeConfig:settings,strictPoints:true});
    return {next,settings};
  }
  async function decide({id,action,value}){
    const d=desk.drafts.find(x=>x.id===id);
    check(d,'草稿已处理或不存在');
    if(action==='edit'){d.value=value;save(file,desk);return}
    check(['approve','reject'].includes(action),'操作无效');
    if(action==='approve'){
      check(value&&typeof value==='object','请检查草稿内容');
      if(Object.hasOwn(templates,d.kind)){
        const {next,settings}=schedule(d,value);
        save(join(dir,'backups',id+'.json'),settings);
        const result=await api('PUT','/api/life',{revision:rt.store.revision('life'),values:next});
        check(result.status===200,result.data?.error||'日程写入失败');
      } else if(d.kind==='memory'){
        rt.memoryManager.create({text:value.text,tags:value.tags});
      } else if(d.kind==='task'){
        const {title,time,date,description}=value;
        check(!rt.calendar.listTasks().some(t=>t.status==='open'&&t.date===date&&t.title===title?.trim()&&t.time===(time??'')),'同一时间已有同名待办');
        rt.calendar.write({type:'task',operationId:id,value:{title,time,date,description,source:d.source??'user',origin:d.origin}});
      } else if(d.kind==='review'){
        check(Number.isInteger(value.dailyDelta)&&value.dailyDelta>=-2&&value.dailyDelta<=10&&Array.isArray(value.eventJudgments)&&value.dailyReport?.trim(),'日常分须为 -2 至 10 整数，需填写事件判定数组与日报');
        const {dailyDelta,eventJudgments,summary,rationale,dailyReport}=value;
        const follow=followUps(value.followUps,offset(d.date,1),offset(d.date,7),2);
        const res=rt.bond.settle({date:d.date,dailyDelta,eventJudgments,summary,rationale,dailyReport,moodCurve:d.curve});
        check(!res.alreadySettled,'已结算，请驳回重复草稿');
        suggest(follow,'bond',d.date+' 好感复盘');
      } else throw Error('未知类型');
    }
    desk.drafts=desk.drafts.filter(x=>x!==d);
    desk.log=[{id,kind:d.kind,date:d.date,at:Date.now(),action},...desk.log.slice(0,49)];
    save(file,desk);
  }
  return {desk,add,generate,decide,suggest};
}

