import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { moodFromSchedule, scheduleMinute as minutes, storiesAt as storiesAtMinute,
  storyKinds, scheduleLabel, validateDayType, daySummary } from '../features/schedule-mood.js';
import { readMultipliers } from '../features/multipliers.js';

const defaultFile = new URL('../data/life.json', import.meta.url);
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const dateOffset = (date,days) => new Date(Date.parse(date+'T00:00:00Z')+days*86_400_000).toISOString().slice(0,10);
// 每天故事条数上限：4 条（schedule-mood 的 influence()/storiesAt() 都按全量遍历，不取前 N 条）。
// scripts/verify-balance.mjs 的「每天事件数 2~4 件」与此一致；day.events 仍是每天最多 2 条，不受影响。
export const maxStoriesPerDay = 4;

// ── 增量校验：读容忍小数，写要求整数（2026-12-05）─────────────────────────
// 规则：mood/energy 都是 0–100 整数点。
// - 读取（挂载 / 面板只读接口 / scheduleDir 文件）：历史小数就地容忍，只标注不改值。
// - 写入（面板保存 life 页）：新建或改动过的条目必须是整数点；与上一次保存完全一致的
//   历史小数条目会被"就地容忍"（否则老数据会让整个保存一直 400）。
const sameDelta = (left, right) =>
  (left?.mood ?? 0) === (right?.mood ?? 0) && (left?.energy ?? 0) === (right?.energy ?? 0);
const keepLegacy = (previousRows, row) =>
  Array.isArray(previousRows) && previousRows.some(old => old?.id === row?.id && sameDelta(old?.delta, row?.delta));

function validateDay(day, {strictPoints = false, previousDay = null} = {}) {
  if(day?.dayType?.load!==undefined)validateDayType(day.dayType);
  if (!Array.isArray(day?.items) || day.items.length > 96) throw new Error('日程缺少 items 或时段过多');
  if (day.affect != null && ['mood','energy'].some(key => Object.hasOwn(day.affect,key) &&
      (!Number.isFinite(day.affect[key]) || Math.abs(day.affect[key]) > 30)))
    throw new Error('日型精力和心情偏移须为 -30 到 30 的数字');
  let last = 0;
  const reminders = new Set();
  for (const row of day.items) {
    if (!row || !clock.test(row.start) || !(clock.test(row.end) || row.end === '24:00') ||
        minutes(row.start) < last || minutes(row.end) <= minutes(row.start) ||
        typeof row.activity !== 'string' || !row.activity.trim()) throw new Error('日程时段无效或重叠');
    if (row.reminderId) {
      if (typeof row.reminderId !== 'string' || reminders.has(row.reminderId)) throw new Error('当天的提醒标识必须唯一');
      reminders.add(row.reminderId);
    }
    last = minutes(row.end);
  }
  if (day.events !== undefined) {
    if (!Array.isArray(day.events) || day.events.length > 2) throw new Error('每天最多设置两个日程事件');
    const ids = new Set();
    for (const event of day.events) {
      const strict = strictPoints && !keepLegacy(previousDay?.events, event);
      if (typeof event?.id !== 'string' || !event.id.trim() || ids.has(event.id) ||
          !clock.test(event.start) || !(clock.test(event.end) || event.end === '24:00') ||
          minutes(event.start) >= minutes(event.end) || typeof event.title !== 'string' || !event.title.trim() ||
          !event.delta || typeof event.delta !== 'object' || !['mood','energy'].some(key => Object.hasOwn(event.delta,key)) ||
          !Object.entries(event.delta).every(([key,value]) => ['mood','energy'].includes(key) &&
            Number.isFinite(value) && (!strict || Number.isInteger(value)) &&
            Math.abs(value) <= (key === 'mood' ? 8 : 6)) ||
          !Number.isFinite(event.halfLifeH) || event.halfLifeH < 0.5 || event.halfLifeH > 8)
        throw new Error('日程事件需要独立 ID、起止时间、标题、有效增量（心情/精力整数点）与 0.5–8 小时半衰期');
      ids.add(event.id);
    }
  }
  if (day.stories !== undefined) {
    // 单位：delta.mood 与 delta.energy 都是 0–100 整数点（小事 ±1~2、中事 ±2~3、大事 ±4~5）。
    // 写入时要求整数点；读取历史小数只标注（schedule-mood 的 legacyDecimal），不拒绝。
    if (!Array.isArray(day.stories) || day.stories.length > maxStoriesPerDay)
      throw new Error('每天最多设置四个故事');
    const ids = new Set();
    const total = {mood:0,energy:0};
    for (const story of day.stories) {
      const strict = strictPoints && !keepLegacy(previousDay?.stories, story);
      if (typeof story?.id !== 'string' || !story.id.trim() || ids.has(story.id) ||
          !clock.test(story.time ?? '') || !storyKinds.includes(story.kind) || !scheduleLabel(story.tag) ||
          typeof story.text !== 'string' || [...story.text.trim()].length < 20 || [...story.text.trim()].length > 40 || !story.delta ||
          typeof story.delta !== 'object' || Array.isArray(story.delta) ||
          !['mood','energy'].some(key => Object.hasOwn(story.delta,key)) ||
          !Object.entries(story.delta).every(([key,value]) => ['mood','energy'].includes(key) &&
            Number.isFinite(value) && (!strict || Number.isInteger(value)) &&
            Math.abs(value) <= (key === 'mood' ? 8 : 5)) ||
          !Number.isFinite(story.halfLifeH) || story.halfLifeH < 0.5 || story.halfLifeH > 8)
        throw new Error('故事需要独立 ID、有效时点、类型、标签、文本、整数点增量与 0.5–8 小时半衰期');
      ids.add(story.id);
      const minute = minutes(story.time);
      if (!day.items.some(row => minutes(row.start) <= minute && minute < minutes(row.end)))
        throw new Error('故事时点必须落在当天某个时段内');
      total.mood += story.delta.mood ?? 0;
      total.energy += story.delta.energy ?? 0;
    }
    if (total.mood < -15 || total.mood > 10 || total.energy < -12 || total.energy > 8)
      throw new Error('当天故事累计超出心情 -15~+10 点、精力 -12~+8 点');
  }
  return day;
}

const dateKey = /^\d{4}-\d\d-\d\d$/;
function validDate(date) {
  if (!dateKey.test(date)) return false;
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}
// 面板「本月总览」的判定区间：只看事件净额（故事 + 日程事件），不含日程时段的固有衰减。
export const monthLimits = Object.freeze({mood:20, energy:20});
const monthKey = /^\d{4}-(?:0[1-9]|1[0-2])$/u;
const round1 = value => Math.round(value * 10) / 10;
const daysInMonth = month => new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate();

export function openLife(options = {}) {
  const { lifeFile = defaultFile, lifeConfig, scheduleDir, strictPoints = false, previousLifeConfig = null } = options;
  const config = lifeConfig ?? JSON.parse(readFileSync(lifeFile, 'utf8').replace(/^\uFEFF/u, ''));
  // 每次结算都重新读一次乘数；传函数时可在面板保存后立即生效，无需重启。
  const multipliers = () => readMultipliers(options.multipliers);
  const storySwitch = config.stories;
  if (storySwitch !== undefined && (!storySwitch || typeof storySwitch !== 'object' ||
      Array.isArray(storySwitch) || storySwitch.enabled !== undefined && typeof storySwitch.enabled !== 'boolean'))
    throw new Error('stories.enabled 须为布尔值');
  // 故事层：显式 true 打开、显式 false 关闭；没有开关时只要数据里真有 stories 就自动计入，
  // 避免日程模块已经输出结构化故事、魂核却仍按“校对数据”忽略。没有 stories 时保持 false。
  const storiesEnabled = storySwitch?.enabled === true ||
    (storySwitch?.enabled === undefined &&
      [config.defaultDay, ...Object.values(config.dates ?? {})].some(day =>
        Array.isArray(day?.stories) && day.stories.length > 0));
  const zone = config.timeZone ?? 'Asia/Shanghai';
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const local = now => {
    const parts = Object.fromEntries(format.formatToParts(now).map(p => [p.type,p.value]));
    return {date:[parts.year,parts.month,parts.day].join('-'),time:parts.hour+':'+parts.minute};
  };
  function localInstant(date,time) {
    const civil = Date.parse(date+'T00:00:00Z') + minutes(time)*60_000;
    let actual = civil;
    for (let i=0;i<3;i++) {
      const shown = local(new Date(actual));
      const missed = civil-Date.parse(shown.date+'T'+shown.time+':00Z');
      if (!missed) break;
      actual += missed;
    }
    return actual;
  }
  // strictPoints=true 时（面板保存）新建/改动过的故事与日程事件必须整数点；
  // previousLifeConfig 是上一次保存的版本，用来容忍未改动的历史小数条目。
  validateDay(config.defaultDay, {strictPoints, previousDay:previousLifeConfig?.defaultDay});
  for (const [date, day] of Object.entries(config.dates ?? {})) {
    if (!validDate(date)) throw new Error('覆盖日期无效');
    validateDay(day, {strictPoints, previousDay:previousLifeConfig?.dates?.[date]});
  }
  function readDay(date) {
    if (lifeConfig && config.dates?.[date]) return config.dates[date];
    if (scheduleDir) {
      try { return validateDay(JSON.parse(readFileSync(join(scheduleDir, date + '.json'), 'utf8').replace(/^\uFEFF/u, ''))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return config.dates?.[date] ?? config.defaultDay;
  }
  function activeDay(date,day) {
    if (!options.eventTasks || !day?.stories?.some(s => s.taskId)) return day;
    const tasks = options.eventTasks();
    return {...day,stories:day.stories.filter(s => !s.taskId || tasks.some(t =>
      t.id===s.taskId && t.date===date && ['open','done'].includes(t.status) &&
      (s.taskTime===undefined || t.time===s.taskTime)))};
  }
  function stateAt(date, time, day = readDay(date), previous = readDay(dateOffset(date,-1))) {
    const same = day === previous;
    day = activeDay(date,day);
    previous = same ? day : activeDay(dateOffset(date,-1),previous);
    const minute = minutes(time);
    const current = day.items.find(row => row.start <= time && row.end > time);
    const next = day.items.find(row => row.start > time);
    const mood = moodFromSchedule(day, { getHours: () => Math.floor(minute / 60), getMinutes: () => minute % 60 },
      previous, storiesEnabled ? day.stories ?? [] : [],
      storiesEnabled && previous !== day ? previous.stories ?? [] : [], multipliers());
    return { date, time, zone, minute, current, next, day, mood, energy:mood.energyPoints,
      storiesEnabled, stories:storiesAtMinute(day, minute),
      remaining: current ? minutes(current.end) - minute : next ? minutes(next.start) - minute : 1440 - minute };
  }
  return {
    settings: () => structuredClone({ ...config, timeZone:zone, dates:config.dates ?? {},
      stories:{enabled:storiesEnabled, ...config.stories} }),
    elapsedStories(month, now = new Date()) {
      if (!storiesEnabled) return [];
      const today = local(now), result = [];
      for (let i=1;i<=31;i++) {
        const date=month+'-'+String(i).padStart(2,'0');
        if(date>today.date)break;
        for(const story of activeDay(date,config.dates?.[date])?.stories??[]){
          if(date<today.date||story.time<=today.time)result.push({...story,date});
        }
      }
      return result;
    },
    preview(date) {
      if (!validDate(date)) throw new Error('预览日期无效');
      const day = readDay(date);
      const previous = readDay(dateOffset(date,-1));
      const curve = Array.from({ length:24 }, (_, hour) => {
        const { time, energy, mood, current } = stateAt(date, String(hour).padStart(2, '0') + ':00', day, previous);
        return { time, energy:Math.round(energy), mood:mood.valence, activity:current?.activity ?? '自由活动' };
      });
      return { day, curve };
    },
    // 只读：某天的时段固有衰减与故事/日程事件明细、小计；日期缺省为角色时区的今天。
    // storiesEnabled 只是标记：故事仍按编写量展示（校对用），是否计入实机看这个开关。
    summary(date = '') {
      const target = date || local(new Date()).date;
      if (!validDate(target)) throw new Error('日期无效');
      return {date:target, planned:Object.hasOwn(config.dates ?? {}, target), storiesEnabled,
        multipliers:multipliers(), ...daySummary(readDay(target), multipliers())};
    },
    // 只读：整月每天的日型与事件净额。没有 dates 覆盖的日期只列进 missing，
    // 不把 defaultDay 当成“已排期”，避免月初就把整月的事件数编造出来。
    // 2026-12-05 修：实机那条「12:40–13:30 下楼取外卖和吃｜鸡米花撒了一茶几」存在
    // day.items[]（带 detail 的日程时段）里，旧版只数 stories/events，月视图永远 0。
    // 2026-12-05 再修（主人定稿口径）：「事件数」不再是 items+stories+events 一锅煮——
    //   事件数（totalEventCount）= 故事 stories + 日程事件 events；
    //   时段 items 单独回 itemCount（与 totals.itemCount）给表格单列或展开明细用。
    // 三个计数都保留旧字段（storyCount / eventCount / itemCount）不动，只新增派生值。
    month(month = '') {
      const target = month || local(new Date()).date.slice(0,7);
      if (!monthKey.test(target)) throw new Error('月份无效');
      const length = daysInMonth(target);
      const dates = Array.from({length},(_,index) => target + '-' + String(index+1).padStart(2,'0'));
      const planned = config.dates ?? {};
      const current = multipliers();
      let mood = 0, energy = 0, inherentMood = 0, inherentEnergy = 0;
      let netMood = 0, netEnergy = 0, itemCount = 0, decimalCount = 0;
      let storyCount = 0, dayEventCount = 0;
      const days = [];
      for (const date of dates) {
        if (!Object.hasOwn(planned, date)) continue;
        const summary = daySummary(readDay(date), current);
        mood += summary.totals.events.mood;
        energy += summary.totals.events.energy;
        inherentMood = round1(inherentMood + summary.totals.inherent.mood);
        inherentEnergy = round1(inherentEnergy + summary.totals.inherent.energy);
        netMood = round1(netMood + summary.totals.net.mood);
        netEnergy = round1(netEnergy + summary.totals.net.energy);
        itemCount += summary.itemCount;
        decimalCount += summary.decimalCount;
        storyCount += summary.stories.length;
        dayEventCount += summary.events.length;
        days.push({date, dayType:summary.dayType, storyCount:summary.stories.length,
          eventCount:summary.events.length, totalEventCount:summary.stories.length+summary.events.length,
          itemCount:summary.itemCount, decimalCount:summary.decimalCount,
          events:summary.totals.events, inherent:summary.totals.inherent, net:summary.totals.net,
          cumulative:{mood, energy}, cumulativeNet:{mood:netMood, energy:netEnergy}});
      }
      return {month:target, daysInMonth:length, storiesEnabled, days,
        totals:{events:{mood, energy}, inherent:{mood:inherentMood, energy:inherentEnergy},
          items:{count:itemCount}, itemCount,
          storyCount, dayEventCount, totalEventCount:storyCount+dayEventCount,
          decimals:{count:decimalCount},
          net:{mood:round1(mood+inherentMood), energy:round1(energy+inherentEnergy)},
          cumulativeNet:{mood:netMood, energy:netEnergy}},
        limits:monthLimits,
        within:{mood:Math.abs(mood) <= monthLimits.mood, energy:Math.abs(energy) <= monthLimits.energy},
        missing:dates.filter(date => !Object.hasOwn(planned, date)),
        multipliers:current};
    },
    at(now = new Date()) {
      const {date,time} = local(now);
      return stateAt(date,time);
    },
    storiesAt(date, time) {
      if (!validDate(date)) throw new Error('故事日期无效');
      if (!clock.test(time)) throw new Error('故事时刻无效');
      return storiesAtMinute(activeDay(date,readDay(date)), minutes(time)).map(story => ({date, ...story}));
    },
    pressureWindows(from,to) {
      const first = Date.parse(local(new Date(from)).date+'T00:00:00Z');
      const last = local(new Date(to)).date;
      const windows = [];
      for (let day = first; ;day += 86_400_000) {
        const date = new Date(day).toISOString().slice(0,10);
        if (date > last) break;
        for (const row of readDay(date).items) {
          const start = localInstant(date,row.start), end = localInstant(date,row.end);
          if (end > start && end >= from && start <= to) windows.push({start,end,activity:row.activity});
        }
      }
      return windows;
    },
    schedule(state, tomorrow = false) {
      const date = tomorrow ? new Date(Date.parse(state.date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10) : state.date;
      const day = tomorrow ? readDay(date) : state.day;
      const current = tomorrow ? '' : '\n' + state.time + ' 正在' + (state.current?.activity ?? '自由活动') +
        '，到下一时段还有 ' + state.remaining + ' 分钟。';
      const events = (day.events ?? []).map(row => row.start+'–'+row.end+' '+row.title);
      const story = typeof day.storyHint === 'string' ? day.storyHint.trim().slice(0,120) : '';
      return ['【生活日程】' + date + ' ' + (day.dayType?.name ?? '') + current,
        ...day.items.map(row => row.start + '–' + row.end + ' ' + row.activity),
        events.length ? '日程内事件 '+events.join('、') : '', story ? '日程备注 '+story : ''].filter(Boolean).join('\n');
    },
    due(state) {
      const tomorrow = new Date(Date.parse(state.date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
      const days = [[state.date, state.day, 0]];
      if (state.minute >= 1425) days.push([tomorrow, readDay(tomorrow), 1440]);
      const due = [];
      for (const [date, day, offset] of days) for (const row of day.items) {
        if (typeof row.reminderId !== 'string' || !row.reminderId.trim()) continue;
        const left = minutes(row.start) + offset - state.minute;
        if (left >= 0 && left <= 15) due.push({ id:'due/' + date + '/' + row.start + '/' + row.reminderId,
          text:'约定提醒：' + date + ' ' + row.start + ' ' + row.activity });
      }
      return due;
    },
    mood(state) {
      return '【精力与心情】' + state.time + ' 精力 ' + Math.round(state.energy) +
        '/100，心情' + state.mood.label + '（' + state.mood.valence.toFixed(2) + '），' +
        '当前' + (state.current?.activity ?? '自由时间') + '，剩余 ' + state.remaining + ' 分钟。';
    },
  };
}
