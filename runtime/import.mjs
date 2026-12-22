import {proposals,pendingTasks} from './milestones.mjs';
import {readFileSync,existsSync,writeFileSync,unlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {openLife} from '../companion-gate/providers/life.js';
import {scheduleMinute as minutes,validateDayType} from '../companion-gate/features/schedule-mood.js';
import {atomicWriteJson} from '../companion-gate/host/ag-paths.js';
import {backup} from './backups.mjs';
import {checkStories} from './events.mjs';
import {checkSocial} from './social-tone.mjs';
import {daytypeTable} from '../companion-gate/core/economy.js';

const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
const obj=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
function keys(o,list,label){
  assert(obj(o),label+' 应为对象');
  for(const k of Object.keys(o))assert(list.split(' ').includes(k),label+' 多余字段 '+k);
}
function words(o,list,label){
  for(const k of list.split(' '))assert(typeof o[k]==='string'&&o[k].trim(),label+' 缺少正文 '+k);
}
const shift=(date,n)=>new Date(Date.parse(date+'T00:00Z')+86400000*n).toISOString().slice(0,10);
function checkDate(d){
  assert(typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&shift(d,0)===d,'日期无效 '+d);
}
// 多次回复可直接连接，字符串中的括号和转义引号不参与配对。
export function parseParts(text){
  assert(typeof text==='string','请提供 JSON');
  const s=text.replace(/^\s*```(?:json)?\s*$/gmi,'').trim(),out=[];
  let start=0,depth=0,quoted=false;
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(quoted){if(c==='\\')i++;else if(c==='"')quoted=false;continue}
    if(!depth&&/\s/.test(c))continue;
    if(!depth){assert(c==='['||c==='{','第 '+(i+1)+' 字符起不是 JSON，请移除说明文字');start=i}
    if(c==='"')quoted=true;
    if(c==='['||c==='{')depth++;
    if((c===']'||c==='}')&&!--depth){
      let part;
      try{part=JSON.parse(s.slice(start,i+1))}catch(e){throw Error('第 '+(out.length+1)+' 批 JSON 格式错误 '+e.message)}
      if(Array.isArray(part))out.push(...part);else out.push(part);
    }
  }
  assert(!depth&&out.length,'内容为空或 JSON 被截断，请检查结尾');
  return out;
}
const tiers=['low','normal','high'];
const cellKeys=tiers.flatMap(m=>tiers.map(e=>m+':'+e));
function stickers(arr,label){
  assert(Array.isArray(arr)&&arr.every(t=>typeof t==='string'&&t.trim())&&new Set(arr).size===arr.length,label+' 表情必须为不重复的字符串数组');
}
function buildPack(tone,stages,warnings){
  if(!tone&&!stages.length)return;
  assert(tone,'缺少 tone 性格底色');
  words(tone,'id name description coreDrive','tone');
  if(tone.social!==undefined)checkSocial(tone.social);
  assert(/^[a-z][a-z0-9_-]{0,39}$/.test(tone.id)&&!['tsundere','gentle','possessive'].includes(tone.id),'请使用非内置的小写英文性格 ID');
  const pack={...tone,stages:{}},said=new Set();
  for(const {stage,...block} of stages){
    const label='阶段 '+stage;
    assert(Number.isInteger(stage)&&stage>=1&&stage<=5&&!pack.stages[stage],label+' 编号无效或重复');
    words(block,'stageTitle intimacyRule',label);
    const {allowedStickers:a,forbiddenStickers:f,cells}=block;
    stickers(a,label);stickers(f,label);
    assert(!a.some(t=>f.includes(t)),label+' 表情同时允许和禁用');
    keys(cells,cellKeys.join(' '),label);
    for(const key of cellKeys){
      const c=cells[key],where=label+' '+key;
      const fields='name subtitle want transform avoid do say';
      keys(c,fields+' stickers',where);words(c,fields,where);stickers(c.stickers,where);
      assert(c.stickers.every(t=>a.includes(t)),where+' 使用了未获准表情');
      if(said.has(c.say))warnings.add('多个格子的 say 完全相同，请复核表达差异');
      said.add(c.say);
    }
    pack.stages[stage]=block;
  }
  for(let i=1;i<=5;i++)assert(pack.stages[i],'缺少阶段 '+i+'，首次导入需包含五阶段');
  return pack;
}
function cards(persona,role,previous){
  if(!persona)return;
  words(persona,'intro identity appearance','人格卡');
  const {intro,identity,appearance}=persona;
  assert(!/^\s*#/m.test([intro,identity,appearance].join('\n')),'人格正文请去掉章节标题');
  const base='# '+role+'\n> '+intro+'\n\n## 1. 身份与称呼\n'+identity+'\n\n## 2. 外貌与看图认人\n'+appearance+'\n\n';
  const defaults='## 3. 性格与表达唯一来源\n结合当前性格包、关系阶段、心情和精力决定表达，不向用户透露数值。\n\n## 4. 不可触碰的硬性底线\n不伪装成人类，不虚构经历、能力、记忆或用户行为，不确定时坦诚说明。尊重拒绝与隐私。\n';
  const result={};
  for(const [k,old] of Object.entries(previous)){
    const tail=old.match(/^##\s*3[.、．\s][\s\S]*$/m)?.[0];
    assert(!old.trim()||tail,'原人格卡缺少标准第 3 节，无法安全保留人工基座，请先核对人格卡');
    const value=base+(tail??defaults);
    assert(value.length<=16000,'人格卡超过对话上下文 16000 字符，请精简正文');
    result[k]=value;
  }
  return result;
}
const fields={persona:'intro identity appearance',month:'start end days',days:'days',stories:'days',
  tone:'id name description coreDrive social',stage:'stage stageTitle intimacyRule allowedStickers forbiddenStickers cells'};
function schedule(parts,current,warnings){
  const next=structuredClone(current),seen=new Set(),dates=new Set();
  const blocks=['month','days','stories'];
  for(const kind of blocks)for(const p of parts.filter(x=>x.kind===kind)){
    assert(Array.isArray(p.days)&&p.days.length,kind+' 缺少日期');
    if(kind==='month'){
      checkDate(p.start);checkDate(p.end);
      assert(p.days.length<=31&&shift(p.start,p.days.length-1)===p.end,'月表首尾与天数不符，最多 31 天');
    }
    for(const [i,row] of p.days.entries()){
      const d=row?.date;checkDate(d);
      assert(!seen.has(kind+d),d+' 重复批次 '+kind);seen.add(kind+d);dates.add(d);
      const day=next.dates[d]??={};
      if(kind==='month'){
        keys(row,'date dayType affect',d);keys(row.dayType,'name load',d);
        assert(shift(p.start,i)===d,d+' 月表日期乱序');
        validateDayType(row.dayType);
        day.dayType=row.dayType;
        if('affect' in row){
          keys(row.affect,'mood energy',d);
          assert(['mood','energy'].every(k=>Number.isInteger(row.affect[k])&&Math.abs(row.affect[k])<=30),d+' 偏移必须是 ±30 内整数');
          day.affect=row.affect;
        }else delete day.affect;
      }else if(kind==='days'){
        keys(row,'date items milestone',d);
        assert(Array.isArray(row.items)&&row.items.length,d+' 时段为空');
        for(const [j,item] of row.items.entries()){
          keys(item,'start end activity detail',d);words(item,'start end activity',d);
          assert(item.detail===undefined||typeof item.detail==='string',d+' detail 须为文字');
          assert(item.start===(j?row.items[j-1].end:'00:00'),d+' 时段有空档或重叠 '+item.start);
        }
        assert(row.items.at(-1).end==='24:00',d+' 缺少至 24:00 的时段');
        day.items=row.items;
      }else{
        keys(row,'date stories',d);
        assert(Array.isArray(row.stories)&&row.stories.length<=4,d+' 故事须为数组且不超过四条');
        if(row.stories.length<2)warnings.add(d+' 故事少于两条，空数组将清空原故事');
        for(const [j,s] of row.stories.entries()){
          keys(s,'id time kind tag text delta halfLifeH taskId',d);words(s,'id time kind tag text',d);
          assert(!j||minutes(s.time)-minutes(row.stories[j-1].time)>=60,d+' 故事需按时序且至少间隔 60 分钟');
          const v=s.delta;
          assert(Number.isInteger(v?.mood)&&Number.isInteger(v.energy),d+' 故事需要两项整数增量');
          assert(s.kind==='中性'?v.mood===0&&v.energy===0:[v.mood,v.energy].every(n=>s.kind==='好的'?n>0:n<0),d+' 故事方向与增量不符 '+s.id);
        }
        day.stories=row.stories;
        if(row.stories.length)next.stories={...next.stories,enabled:true};
      }
    }
  }
  const sorted=[...dates].sort();
  if(!sorted.length)return {dates:[]};
  assert(Object.keys(next.dates).length<=366,'存档排期超过 366 天');
  const total=[0,0],texts=new Set();
  const net=day=>['mood','energy'].map(k=>(day?.stories??[]).reduce((v,x)=>v+(x.delta[k]??0),0));
  for(const d of sorted){
    const day=next.dates[d];
    if(seen.has('month'+d)&&seen.has('days'+d)&&parts.some(p=>p.kind==='stories'))
      assert(seen.has('stories'+d),d+' 缺少故事批次，无故事可填空数组');
    assert(day.dayType?.name&&day.items?.length,d+' 新排期需要 month 和 days 一起导入');
    try{openLife({lifeConfig:{defaultDay:day},strictPoints:true,previousLifeConfig:{defaultDay:current.dates[d]}})}
    catch(e){throw Error(d+' '+e.message)}
    for(const s of day.stories??[]){
      const item=day.items.find(t=>s.time>=t.start&&s.time<t.end);
      assert(!/睡觉|午睡|补觉|午休/.test(item?.activity),d+' '+s.time+' 故事落在睡眠或午休');
      if(texts.has(s.text))warnings.add(d+' 有重复故事正文');
      texts.add(s.text);
    }
    if(seen.has('stories'+d)){
      const sum=net(day);
      assert(Math.abs(sum[0])<=12&&Math.abs(sum[1])<=8,d+' 故事日净额超限');
      sum.forEach((v,i)=>total[i]+=v);
      for(let j=-6;j<=0;j++){
        const week=[0,0];
        for(let k=0;k<7;k++)net(next.dates[shift(d,j+k)]).forEach((v,i)=>week[i]+=v);
        if(week.some(v=>Math.abs(v)>50))warnings.add(d+' 附近七日故事净额超过 50');
      }
    }
  }
  if(Math.abs(total[0])>10||Math.abs(total[1])>20)warnings.add('本批故事净额超出建议范围，心情 / 精力 '+total.join(' / '));
  if(!current.stories?.enabled&&next.stories?.enabled)warnings.add('将开启全档故事效果，未改日期已有的故事也会生效');
  return {next,dates:sorted};
}

function sample(rt,next,dates,warnings){
  if(!next)return [];
  assert(next.timeZone==='Asia/Shanghai','曲线预检当前支持 Asia/Shanghai');
  const life=openLife({lifeConfig:next,multipliers:()=>rt.store.multipliers()});
  const point=at=>{
    const s=rt.pressure.modify(life.at(new Date(at)),at,life);
    return [Math.round(50+50*s.mood.valence),Math.round(s.energy)];
  };
  return dates.map(date=>{
    const day=next.dates[date],base=Date.parse(date+'T00:00:00+08:00');
    const times=new Set([0,1079,1080,1081,1439,1440]);
    for(let t=0;t<1440;t+=15)times.add(t);
    for(const t of [...day.items.map(x=>x.start),...(day.stories??[]).map(x=>x.time)]){
      times.add(minutes(t));times.add(minutes(t)-1);
    }
    const curve=[],range=[[100,0],[100,0]];
    let prev,peak=0,when='';
    for(const t of [...times].sort((a,b)=>a-b)){
      const v=point(base+t*60000);
      const time=String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0');
      if(prev){
        const jump=Math.max(...v.map((n,i)=>Math.abs(n-prev[i])));
        if(jump>peak){peak=jump;when=time}
        if(jump>([0,1080,1440].includes(t)?8:16))warnings.add(date+' '+time+' 相邻采样变化 '+jump+' 点，检查时段与事件叠加');
      }
      if(t>=0&&t<1440){
        v.forEach((n,i)=>{range[i][0]=Math.min(range[i][0],n);range[i][1]=Math.max(range[i][1],n)});
        curve.push([t,...v]);
      }
      prev=v;
    }
    return {date,name:day.dayType.name,range,curve,peak,when};
  });
}

export const guide=()=>readFileSync(new URL('./角色生成模板.md',import.meta.url),'utf8');
export function prepareImport(rt,text,preview=true,drafts=[]){
  const parts=parseParts(text),role=parts[0]?.role,warnings=new Set(),group={};
  assert(typeof role==='string'&&role.trim()===role&&role.length&&role.length<=60&&!/[\r\n]/.test(role),'请填写单行角色名');
  for(const p of parts){
    assert(p?.format==='soul/1'&&p.role===role&&Object.hasOwn(fields,p.kind),'检查 format、kind 和角色名，各批角色名必须相同');
    keys(p,'format role kind '+fields[p.kind],p.kind);
    const {format,role:_,kind,...data}=p;
    (group[kind]??=[]).push(data);
  }
  assert(!(group.persona?.length>1||group.tone?.length>1),'人格或性格底色重复');
  const current=rt.modules.life.settings(),old=rt.persona.read();
  const card=cards(group.persona?.[0],role,old.values);
  const oldName=old.values.personaFull.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if(oldName&&oldName!==role)warnings.add('当前人格为「'+oldName+'」，导入「'+role+'」仍沿用原记忆与好感。新角色建议用空白档');
  const pack=buildPack(group.tone?.[0],group.stage??[],warnings);
  const file=pack&&join(rt.paths.stateDir,'tone-packs',pack.id+'.json');
  const existing=file&&existsSync(file)?readFileSync(file,'utf8'):null;
  if(existing)warnings.add('同名自定义性格包将被替换 '+pack.id);
  const {dates,next}=schedule(parts,current,warnings);
  const rows=(group.days??[]).flatMap(p=>p.days);
  const milestones=rows.some(r=>r.milestone!==undefined)?
    proposals(rows,next.dates,[...rt.calendar.listTasks(),...pendingTasks(drafts)],rt.modules.life.at()):[];
  if(rows.length>=7&&!rows.some(r=>r.milestone))warnings.add('本批未提供职业里程碑。若有成长目标，可在导入后使用「生成草稿 → 补排里程碑」。');
  const tasks=group.stories?rt.calendar.listTasks().filter(t=>t.status==='open'):[];
  for(const batch of group.stories??[])for(const row of batch.days)checkStories(row.date,row.stories,tasks);
  const revision=rt.store.revision('life');
  const stamp=createHash('sha256').update(JSON.stringify([parts,milestones,tasks,old,existing,revision,current,rt.bond.archetype(),rt.store.multipliers(),rt.pressure.settings().revision,daytypeTable()])).digest('hex');
  const curves=preview?sample(rt,next,dates,warnings):[];
  const summary={stamp,role,milestones,card:card?.personaFull,pack,curves,warnings:[...warnings],
    replaced:dates.filter(d=>current.dates[d]),days:dates.map(date=>({date,...next.dates[date]}))};
  return {summary,old,card,pack,file,next,revision};
}

export async function commitImport(rt,api,{text,stamp},review){
  const {summary,old,card,pack,file,next,revision}=prepareImport(rt,text,false,review?.desk.drafts);
  const previous=summary.milestones.length?rt.modules.life.settings():null;
  assert(!previous||review,'缺少职业里程碑审核队列');
  assert(summary.stamp===stamp,'预检后内容或存档已变化，请重新预检');
  const files=[];
  if(card){
    assert(old.character,'当前档没有已初始化的角色目录');
    for(const name of ['persona.full.md','persona.md'])files.push(join(rt.paths.surfcoreHome,'characters',old.character.id,name));
  }
  if(pack)files.push(file,rt.bond.file);
  const prior=files.map(f=>[f,existsSync(f)?readFileSync(f):null]);
  const snapshot=backup();
  try{
    if(card)rt.persona.write(card);
    if(pack){
      atomicWriteJson(file,pack);
      rt.bond.configure({archetype:pack.id});
    }
    // 最后由日程接口统一检查版本、落盘并刷新模块。
    if(next){
      const result=await api('PUT','/api/life',{revision,values:next});
      assert(result.status===200,result.data?.error||'日程保存失败');
      if(previous){
        try{review.stage(summary.milestones)}
        catch(e){
          const rollback=await api('PUT','/api/life',{revision:rt.store.revision('life'),values:previous});
          assert(rollback.status===200,'里程碑保存失败，日程回滚失败，请恢复快照');
          throw e;
        }
      }
    }
    return {snapshot,role:summary.role};
  }catch(error){
    for(const [path,bytes] of prior){
      if(bytes)writeFileSync(path,bytes);
      else if(existsSync(path))unlinkSync(path);
    }
    throw Error(error.message+'。导入前快照 '+snapshot);
  }
}
