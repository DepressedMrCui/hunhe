import { defaultMultipliers, readMultipliers, scaleDelta } from './multipliers.js';

const dailyBias = {
  上班日:[-4,-3], 加班日:[-12,-9], 棚拍日:[-25,-8], 直播日:[-10,-20],
  摸鱼日:[25,8], 休息日:[18,15], 宅家日:[12,8], 外出日:[-5,8], 特别日:[0,12],
  选购日:[-6,6], 创作日:[-5,6], 外景日:[-9,8],
};
const circadian = [[0,30],[120,28],[360,37],[480,62],[600,72],[840,71],[1080,72],[1260,61],[1440,30]];
const commute = /通勤|坐地铁|挤地铁|赶路|坐车去|早班车/u;
const recovery = /睡觉|睡到|补觉|赖床|午休|休息|洗澡|泡澡|躺|早午饭|晚饭|吃饭|散步/u;
const heavy = /开会|加班|棚拍|赶工|拍摄|换装拍|连拍|工作|上班|上课|开工|场照|商演|录制/u;
const light = /剪片|剪视频|修图|导出|备货|选片|选购|逛展|逛摊/u;
const positive = /奶茶|火锅|咖啡|好吃|追剧|游戏|散步|朋友|聊天|收到|看书|晒太阳/u;
const negative = /堵车|被骂|挨批|排队|下雨没带伞|头疼|熬夜|失眠|吵架/u;
const anticipate = /出门|见|逛|电影|看展|旅行|聚会|演出/u;
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));
// ── 单位约定（改之前先读，别再错一次）────────────────────────────────
// 存储层 life.json：stories[].delta.mood 与 stories[].delta.energy 都是 0–100 整数点。
// 计算层 moodFromSchedule()/influence()：mood 与 energyPoints 也都是 0–100 点，直接相加。
// 没有 ×100 / ÷100 的换算；对外 state.energy 同样是 0–100 点。
// day.events[] 的 delta.mood / delta.energy 也直接按点存储和计算。
// gain/loss 乘数只作用于 delta（正数乘 gain、负数乘 loss），0 不动；乘数非 1 时
// 每处 delta 结算后四舍五入到整数点，最后的 5–95 / -12~+8 等 clamp 由本文件负责。
export const storyKinds = ['好的','坏的','中性'];
// 展示名称随世界观变化，负荷档位独立参与数值计算。
export const dayLoads = {high:'高压',normal:'普通',rest:'休息',none:'不计每小时变化'};
export const scheduleLabel = value => typeof value==='string' && value===value.trim() &&
  value.length>0 && [...value].length<=24 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
export function validateDayType(type) {
  if(!scheduleLabel(type?.name))throw Error('日型名称须为 1–24 字单行文字，首尾不留空格');
  if(type.load!==undefined&&(typeof type.load!=='string'||!Object.hasOwn(dayLoads,type.load)))
    throw Error('日型负荷请选 high、normal、rest 或 none');
}
export const storyTags = ['拍摄顺利','拍摄事故','客户好评','客户挑剔','器材故障','交通延误','天气影响',
  '抢到好货','买贵了','买到假货','弹幕热闹','弹幕冷清','直播掉线','灵感来了','创作卡壳',
  '朋友相聚','独自放空','身体不适','睡得好'];
// 六个半衰期后只剩 1/64，作为“仍在衰减窗口内”的默认截断。
export const storyWindowFactor = 1 / 64;
export function scheduleMinute(time) {
  const [hour,minute] = time.split(':').map(Number);
  return 60*hour + minute;
}

export function storiesAt(day, minute, {minFactor = storyWindowFactor} = {}) {
  const rows = [];
  for (const story of day?.stories ?? []) {
    const start = scheduleMinute(story.time);
    if (start > minute) continue;
    const factor = 2 ** (-(minute - start) / (story.halfLifeH * 60));
    if (factor < minFactor) continue;
    rows.push({...story, start, elapsedMin:minute - start, factor,
      // decayed 保持存储单位（mood / energy 都是点），也保持未乘全局乘数的原值，便于调试。
      decayed:{mood:(story.delta?.mood ?? 0)*factor,energy:(story.delta?.energy ?? 0)*factor}});
  }
  return rows;
}

export function activityMode(title = '') {
  if (/直播/u.test(title) && !/整理直播角|下播|直播复盘/u.test(title)) return 'live';
  if (commute.test(title)) return 'commute';
  if (heavy.test(title)) return 'work';
  if (recovery.test(title)) return 'rest';
  return light.test(title) ? 'light' : 'free';
}

function bias(day,key,index) {
  const value = day?.affect?.[key];
  const name=day?.dayType?.name;
  return Number.isFinite(value) ? clamp(value,-30,30) : Object.hasOwn(dailyBias,name) ? dailyBias[name][index] : 0;
}

// 日程时段的固有衰减目标值：精力半衰期 rest 取 62 分钟、其余 115 分钟，心情固定 90 分钟。
function slotTargets(day,mode) {
  // Work and recovery accumulate with elapsed time and continue to matter after the slot.
  const work = day?.dayType?.name==='棚拍日' ? -23 : day?.dayType?.name==='外景日' ? -12 : -19;
  return {energy:{live:-14,work,commute:-13,light:-5,rest:15,free:2}[mode],
    mood:{live:-22,work:-9,commute:-9,light:0,rest:3,free:0}[mode]};
}

// 一个时段累计到 minute 的固有衰减（面板只读展示与 influence() 完全同源）。
function slotImpact(day,item,minute,multipliers) {
  const start = scheduleMinute(item.start), end = scheduleMinute(item.end);
  const elapsed = Math.min(end,minute)-start, since = Math.max(0,minute-end);
  const weight = half => (1 - 2 ** (-elapsed/half)) * 2 ** (-since/half);
  const mode = activityMode(item.activity);
  const {energy:energyTarget, mood:moodTarget} = slotTargets(day,mode);
  const text = item.activity + ' ' + (item.detail ?? '');
  // 日程扣减走 loss，休息恢复走 gain；每项按自己的符号结算，不混乘。
  return {mode,
    energy:scaleDelta(energyTarget * weight(mode === 'rest' ? 62 : 115),multipliers),
    mood:scaleDelta((moodTarget + (positive.test(text) ? 6 : 0) - (negative.test(text) ? 6 : 0)) * weight(90),multipliers)};
}

function influence(day,minute,stories = [], multipliers = defaultMultipliers) {
  let energy = 0, mood = 0, eventEnergy = 0, eventMood = 0, storyEnergy = 0, storyMood = 0;
  for (const item of day?.items ?? []) {
    if (scheduleMinute(item.start) >= minute) break;
    const impact = slotImpact(day,item,minute,multipliers);
    energy += impact.energy;
    mood += impact.mood;
  }
  for (const event of day?.events ?? []) {
    const start = scheduleMinute(event.start), end = scheduleMinute(event.end);
    if (minute < start) continue;
    const decay = 2 ** (-Math.max(0,minute-end)/(event.halfLifeH*60));
    eventMood += scaleDelta((event.delta.mood ?? 0)*decay,multipliers);
    eventEnergy += scaleDelta((event.delta.energy ?? 0)*decay,multipliers);
  }
  for (const story of stories) {
    const start = scheduleMinute(story.time);
    if (minute < start) continue;
    const decay = 2 ** (-(minute-start)/(story.halfLifeH*60));
    storyMood += scaleDelta((story.delta?.mood ?? 0)*decay,multipliers); // mood 存储即点
    storyEnergy += scaleDelta((story.delta?.energy ?? 0)*decay,multipliers); // energy 存储即点
  }
  return {energy,mood,eventEnergy:clamp(eventEnergy,-12,8),eventMood:clamp(eventMood,-15,10),
    storyEnergy:clamp(storyEnergy,-12,8),storyMood:clamp(storyMood,-15,10)};
}

export function moodLabel(valence) {
  if (valence >= 0.45) return '挺好';
  if (valence >= 0.12) return '还行';
  return valence >= -0.25 ? '一般' : '有点糟';
}

const sleepActivity = /睡觉|睡到|补觉|午休/u;
const SLEEP_BAND = Object.freeze({ mood:[52,68], energy:[56,78] });
const SLEEP_CENTER = Object.freeze({ mood:58, energy:66 });
const smoothstep = t => t*t*(3-2*t);

function rawPoints(day, minute, previous, stories, previousStories, multipliers) {
  const at = Math.max(0, Math.min(1439, minute));
  const index = circadian.findIndex(([mark]) => mark > at);
  const [from,start] = circadian[index-1], [to,end] = circadian[index];
  const level = start + (end-start)*(at-from)/(to-from);
  const weight = clamp((at-420)/840,0,1)*0.4;
  const carry = 0.4 * 2 ** (-at/160);
  const local = influence(day,at,stories,multipliers), prior = influence(previous,at+1440,previousStories,multipliers);
  return {
    energy: level + weight*bias(day,'energy',0) + carry*bias(previous,'energy',0) +
      clamp(local.energy+prior.energy,-25,15) + local.eventEnergy + prior.eventEnergy +
      local.storyEnergy + prior.storyEnergy,
    mood: 50 + (level-50)*0.5 + weight*bias(day,'mood',1) + carry*bias(previous,'mood',1) +
      clamp(local.mood+prior.mood,-24,18) + local.eventMood + prior.eventMood +
      local.storyMood + prior.storyMood,
  };
}

// 睡前值 → 早晨目标：正常区间内做均值回归；睡前过高会“睡不着”反而压低精力。
function sleepTarget(pre) {
  const pick = (key) => clamp(SLEEP_CENTER[key] + 0.45*(pre[key]-SLEEP_CENTER[key]),
    SLEEP_BAND[key][0], SLEEP_BAND[key][1]);
  const target = { mood:pick('mood'), energy:pick('energy') };
  if (pre.mood >= 85) target.mood = Math.min(target.mood, 64);
  if (pre.energy >= 85) target.energy = Math.min(target.energy, 62);
  if (pre.energy <= 30) target.energy = Math.max(target.energy, 56);
  return target;
}

function preSleepPoints(day, item, previous, stories, previousStories, multipliers) {
  const start = scheduleMinute(item.start);
  // 只有正好零点入睡才需要借用昨日终值。熬夜后入睡使用当晚实际作息。
  if (start === 0) return rawPoints(previous, 1439, undefined, previousStories ?? [], [], multipliers);
  return rawPoints(day, start-1, previous, stories, previousStories, multipliers);
}

export function moodFromSchedule(day, now = new Date(), previous, stories = [], previousStories = [],
  multipliers = defaultMultipliers, options = {}) {
  const minute = now.getHours()*60 + now.getMinutes();
  const items = day?.items ?? [];
  const current = items.find(item => scheduleMinute(item.start) <= minute && minute < scheduleMinute(item.end));
  const next = items.filter(item => scheduleMinute(item.start) > minute).slice(0,2);
  const points = rawPoints(day, minute, previous, stories, previousStories, multipliers);
  let rawMood = points.mood, rawEnergy = points.energy;
  // 睡前结算：睡眠时段从睡前值平滑插到早晨目标；醒后 3 小时把差值衰减回日程曲线。
  if (options.sleepSettlement !== false) {
    const sleepItem = current && sleepActivity.test(current.activity) ? current : null;
    if (sleepItem) {
      const start = scheduleMinute(sleepItem.start), end = scheduleMinute(sleepItem.end);
      const pre = preSleepPoints(day, sleepItem, previous, stories, previousStories, multipliers);
      const target = sleepTarget(pre);
      const t = smoothstep(clamp((minute-start)/Math.max(1,end-start),0,1));
      rawMood = pre.mood + (target.mood-pre.mood)*t;
      rawEnergy = pre.energy + (target.energy-pre.energy)*t;
    } else {
      const ended = items
        .filter(item => sleepActivity.test(item.activity) && scheduleMinute(item.end) <= minute)
        .sort((a,b) => scheduleMinute(b.end)-scheduleMinute(a.end))[0];
      if (ended && minute - scheduleMinute(ended.end) < 180) {
        const wake = scheduleMinute(ended.end);
        const pre = preSleepPoints(day, ended, previous, stories, previousStories, multipliers);
        const target = sleepTarget(pre);
        const wakeRaw = rawPoints(day, wake, previous, stories, previousStories, multipliers);
        const k = 1-smoothstep((minute-wake)/180);
        rawMood += (target.mood - wakeRaw.mood)*k;
        rawEnergy += (target.energy - wakeRaw.energy)*k;
      }
    }
  }
  // 乘数非 1 时先四舍五入到整数点，再按 5–95 clamp；默认 1.0 保持迁移前的连续值。
  const scaled = multipliers.gain !== 1 || multipliers.loss !== 1;
  const energyPoints = clamp(scaled ? Math.round(rawEnergy) : rawEnergy,5,95);
  const moodPoints = clamp(scaled ? Math.round(rawMood) : rawMood,5,95);
  const valence = (moodPoints-50)/50;
  const anticipation = next.filter(item => anticipate.test(item.activity)).length*0.25;
  const label = moodLabel(valence);
  const energyText = energyPoints < 40 ? '精力很低' : energyPoints < 60 ? '有点乏' : '还算有精神';
  const expression = label === '挺好' ? (anticipation >= 0.4 ? '开心' : '微笑') :
    label === '有点糟' ? '无语' : energyPoints < 40 ? '困倦' : '平静';
  const line = '【此刻的心情】'+label+' · '+energyText+(current ? '；正在'+current.activity : '');
  return {label,line,expression,valence,energyPoints,anticipation,slot:current ? current.start+'-'+current.end : ''};
}

// ── 面板只读汇总（数值调测页）────────────────────────────────────────────
// 口径（改之前先读）：
// - items 的 energy/mood 是「该时段内的固有净变化」：段首到段末 influence() 的差值，
//   含前面时段在本段内的继续衰减；整天的 items 相加就是当天结束时的固有累计。
//   单位是 0–100 **整数点**（2026-12-05 修）：显示层不再输出小数，逐段四舍五入到整数，
//   避免实机出现「心情 −2.2 / 精力 −5.9」这种违反整数点规则的行。
//   （代价：逐段取整后与连续曲线末值最多差半点的零头，换来行与行的和能对上。）
// - stories/events 的 delta 是存储原值（新建要求整数点；历史小数照读并标注 legacyDecimal）。
// - 汇总与 influence() 同口径：故事、日程事件各自按 −15~+10（心情）/ −12~+8（精力）
//   截断后再相加；items 不截断（模型的 ±25/±15 截断发生在影响合并处）。
// - 日型 affect（日型偏移）只随时刻加权计入 moodFromSchedule，不进这些合计。
const round1 = value => Math.round(value * 10) / 10;
const wholePoint = value => Math.round(Number.isFinite(value) ? value : 0);

export function slotDeltas(day, multipliers = defaultMultipliers) {
  let previous = influence(day,0,[],multipliers);
  return (day?.items ?? []).map(item => {
    const current = influence(day,scheduleMinute(item.end),[],multipliers);
    const row = {start:item.start,end:item.end,activity:item.activity,detail:item.detail ?? '',
      mode:activityMode(item.activity),
      mood:wholePoint(current.mood-previous.mood), energy:wholePoint(current.energy-previous.energy)};
    previous = current;
    return row;
  });
}

// 历史数据里 delta 可能带小数（老版本允许写）；读取就地容忍，并在面板上标注。
function legacyDecimal(delta) {
  return ['mood','energy'].some(key => Object.hasOwn(delta ?? {}, key) && !Number.isInteger(delta[key]));
}

function eventRows(rows, multipliers, dated) {
  return rows.map(row => ({
    id:row.id,
    ...(dated ? {start:row.start,end:row.end,title:row.title} : {time:row.time,kind:row.kind,tag:row.tag,text:row.text}),
    halfLifeH:row.halfLifeH,
    delta:{mood:row.delta?.mood ?? 0, energy:row.delta?.energy ?? 0},
    applied:{mood:scaleDelta(row.delta?.mood ?? 0,multipliers), energy:scaleDelta(row.delta?.energy ?? 0,multipliers)},
    // 小数（历史）：只标注，不改值，也不参与"新建要求整数"的校验——校验在 providers/life.js。
    legacyDecimal:legacyDecimal(row.delta),
  }));
}

function eventNet(rows) {
  const mood = rows.reduce((total,row) => total+row.applied.mood,0);
  const energy = rows.reduce((total,row) => total+row.applied.energy,0);
  return {mood:clamp(mood,-15,10), energy:clamp(energy,-12,8)};
}

// 一天的计划与事件明细 + 小计；只读，不写任何配置。
export function daySummary(day, multipliers = defaultMultipliers) {
  const items = slotDeltas(day,multipliers);
  const stories = eventRows(day?.stories ?? [],multipliers,false);
  const events = eventRows(day?.events ?? [],multipliers,true);
  const storiesNet = eventNet(stories), eventsNet = eventNet(events);
  const inherent = {
    mood:round1(items.reduce((total,row) => total+row.mood,0)),
    energy:round1(items.reduce((total,row) => total+row.energy,0)),
  };
  const eventsTotal = {mood:storiesNet.mood+eventsNet.mood, energy:storiesNet.energy+eventsNet.energy};
  return {
    dayType:day?.dayType?.name ?? '',
    mood:typeof day?.mood === 'string' ? day.mood : '',
    affect:day?.affect ?? null,
    items, stories, events,
    // 月视图用：items（日程时段）也是事件——实机那条「12:40–13:30 下楼取外卖和吃｜
    // 鸡米花撒了一茶几」就存在 items[] 里，只有 storyCount/eventCount 时会被算成 0。
    itemCount:items.length,
    decimalCount:[...stories,...events].filter(row => row.legacyDecimal).length,
    totals:{
      inherent,
      stories:storiesNet,
      dayEvents:eventsNet,
      events:eventsTotal,
      net:{mood:round1(inherent.mood+eventsTotal.mood), energy:round1(inherent.energy+eventsTotal.energy)},
    },
  };
}
