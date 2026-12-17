import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLife} from '../companion-gate/providers/life.js';
import {openPressure} from '../companion-gate/providers/pressure.js';
import {openStateCore} from '../companion-gate/core/state-core.js';
import {openWrites} from '../companion-gate/core/state-writes.js';
import {openCalendar} from '../companion-gate/providers/calendar.js';
import {overrideDaytypes} from '../companion-gate/core/economy.js';

const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const sample=read(new URL('../companion-gate/data/life.json',import.meta.url));
const days=['棚拍日','外景日','直播日','选购日','创作日','休息日','摸鱼日'];
const start=Date.parse('2026-01-01T00:00Z');
for(let i=0;i<days.length;i++){
  const date=new Date(start+i*86400000).toISOString().slice(0,10);
  sample.dates[date]={...sample.defaultDay,dayType:{name:days[i]}};
}
const config=process.argv[2]?read(process.argv[2]):{};
const lifeConfig=config.pages?.life??sample;
if(process.argv[3])overrideDaytypes(read(process.argv[3]));
assert.equal(lifeConfig.timeZone,'Asia/Shanghai');
const opts={lifeConfig,roleId:'smoke',conversationKey:'private:0',stateDir:mkdtempSync(join(tmpdir(),'soul-passive-')),
  multipliers:()=>config.pages?.probe?.multipliers??{gain:1,loss:1}};
const life=openLife(opts),calendar=openCalendar({...opts,calendarDir:opts.stateDir},()=>life.at().date);
const writes=openWrites(opts,calendar,()=>({life}),(_,e)=>{throw e},()=>{});
const pressure=openPressure(opts);
const core=openStateCore({...opts,life,writes,pressure});
const dates=Object.keys(lifeConfig.dates).sort();
assert.ok(dates.length);
let count=0,evening=0,midnight=0,prev=null,maxJump=0,largest,range={mood:[100,0],energy:[100,0]};
const rows=['day,time,mood,energy'];
for(const [i,date] of dates.entries()){
  const base=Date.parse(date+'T00:00:00+08:00');
  const times=[...new Set([...Array.from({length:96},(_,n)=>n*15),1079,1081,1439])].sort((a,b)=>a-b);
  for(const m of times){
    const at=base+m*60000,s=core.snapshot({at});
    const t=String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
    assert.ok(!s.drivers.some(d=>d.missing),date+' '+t+' missing '+s.drivers.filter(d=>d.missing).map(d=>d.source));
    for(const k of ['mood','energy']){
      assert.ok(Number.isInteger(s[k])&&s[k]>=0&&s[k]<=100);
      assert.equal(s.drivers.reduce((n,d)=>n+d[k],0),s[k]);
      range[k]=[Math.min(range[k][0],s[k]),Math.max(range[k][1],s[k])];
      if(prev&&at-prev.at<=900000){
        const jump=Math.abs(s[k]-prev[k]);
        if(m===1080)evening=Math.max(evening,jump);
        if(m===0)midnight=Math.max(midnight,jump);
        if(jump>maxJump){maxJump=jump;largest={day:i+1,time:t,key:k,from:prev[k],to:s[k]}}
      }
    }
    if(m===1080)assert.deepEqual(core.snapshot({at}),s);
    rows.push([i+1,t,s.mood,s.energy].join(','));
    count++;prev={at,mood:s.mood,energy:s.energy};
  }
}
assert.equal(core.receipt({from:dates[0],to:dates.at(-1)}).length,0);
assert.ok(evening<=8 && midnight<=8,'18:00 或跨日出现超过 8 点的跳变，请检查时间边界和同期事件');
assert.ok(maxJump<=16,'抽样曲线存在大幅跳变');
if(process.env.SOUL_CURVE_CSV)writeFileSync(process.env.SOUL_CURVE_CSV,rows.join('\n')+'\n');
console.log(JSON.stringify({days:dates.length,count,range,evening,midnight,maxJump,largest},null,2));
