import { readFileSync, statSync } from 'node:fs';

// ── 数值经济配置层（0.2.0-test.12）──────────────────────────────────────
// 三份 JSON 是唯一数值来源，代码里不写死任何行动点数/衰减率/CD 参数：
//   data/actions.json        行动表（每日限额、心情/精力 delta、时段条件）
//   data/daytype-decay.json  三档日型每小时速率（从 00:00 起按分钟累积）
//   data/probe.json          探针开关（economy.enabled / daytypeDecay / interactionCd）
// 每次调用都 stat 一次，mtime+size 变了才重读，所以改 JSON 后下一条消息生效，
// 不需要重启 DSH。校验失败直接抛错（不带病跑）。
//
// 单位约定：mood / energy 都是 0–100 整数点；rate 是「点/小时」。
const files = {
  actions: new URL('../data/actions.json', import.meta.url),
  decay: new URL('../data/daytype-decay.json', import.meta.url),
  probe: new URL('../data/probe.json', import.meta.url),
};
const cache = new Map();
const formatters = new Map();
// fallback=none 的未列日型日志：同一份配置（revision）下同类日型只记一条，避免每 tick 刷屏。
// 日型改名或日型表 revision 提升后会重新记一条；daytypeFallbackLog() 供测试/面板对账。
const fallbackHits = new Map();
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const idPattern = /^[a-z][a-z0-9]*(?:\.[a-z0-9]+)*$/u;
const minuteOf = time => {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
};
const finite = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
const signed = value => Number.isFinite(value) ? (value >= 0 ? '+' : '') + (Math.round(value * 10) / 10) : '?';

function readJson(key, validate) {
  const file = files[key];
  let stat;
  try { stat = statSync(file); }
  catch { throw new Error('经济配置缺失：' + file.pathname); }
  const hit = cache.get(key);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.value;
  let value;
  try { value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')); }
  catch (error) { throw new Error('经济配置不是合法 JSON：' + file.pathname + '（' + error.message + '）'); }
  if (typeof validate === 'function') validate(value);
  cache.set(key, {mtimeMs:stat.mtimeMs, size:stat.size, value});
  return value;
}

function validateActions(value) {
  if (!object(value) || !Array.isArray(value.actions) || value.actions.length < 1 || value.actions.length > 40)
    throw new Error('actions.json 需要 1–40 条 actions');
  if (!Number.isSafeInteger(value.slotMinutes) || value.slotMinutes < 0 || value.slotMinutes > 1440)
    throw new Error('actions.json 的 slotMinutes 需要 0–1440 的整数');
  // 精力闸门：表级 energyFloor 以下只剩 always:true 的 idle；每项 minEnergy 是该项自己的下限。
  if (value.energyFloor !== undefined &&
      (!Number.isSafeInteger(value.energyFloor) || value.energyFloor < 0 || value.energyFloor > 100))
    throw new Error('actions.json 的 energyFloor 需要 0–100 的整数');
  const ids = new Set();
  for (const action of value.actions) {
    if (!object(action) || typeof action.id !== 'string' || !idPattern.test(action.id) || ids.has(action.id))
      throw new Error('actions.json 有重复或非法的行动 id：' + JSON.stringify(action?.id ?? null));
    ids.add(action.id);
    if (typeof action.label !== 'string' || !action.label.trim() || action.label.length > 24)
      throw new Error('行动 ' + action.id + ' 缺少 1–24 字的 label');
    if (!Number.isSafeInteger(action.limit) || action.limit < 0 || action.limit > 999)
      throw new Error('行动 ' + action.id + ' 的 limit 需要 0–999 的整数');
    if (action.slotGroup !== undefined || action.slotLimit !== undefined) {
      if (typeof action.slotGroup !== 'string' || !idPattern.test(action.slotGroup))
        throw new Error('行动 ' + action.id + ' 的 slotGroup 需要合法 id');
      if (!Number.isSafeInteger(action.slotLimit) || action.slotLimit < 0 || action.slotLimit > 999)
        throw new Error('行动 ' + action.id + ' 的 slotLimit 需要 0–999 的整数');
    }
    if (action.slotLimits !== undefined) {
      if (!object(action.slotLimits)) throw new Error('行动 ' + action.id + ' 的 slotLimits 需要对象');
      for (const slot of ['morning','afternoon','evening']) {
        if (!Number.isSafeInteger(action.slotLimits[slot]) || action.slotLimits[slot] < 0 || action.slotLimits[slot] > 999)
          throw new Error('行动 ' + action.id + ' 的 slotLimits.' + slot + ' 需要 0–999 的整数');
      }
    }
    if (action.hourlyLimit !== undefined &&
        (!Number.isSafeInteger(action.hourlyLimit) || action.hourlyLimit < 0 || action.hourlyLimit > 999))
      throw new Error('行动 ' + action.id + ' 的 hourlyLimit 需要 0–999 的整数');
    if (!finite(action.mood, -30, 30) || !finite(action.energy, -30, 30))
      throw new Error('行动 ' + action.id + ' 的 mood/energy 需要 -30–30 的数字');
    if (action.minEnergy !== undefined &&
        (!Number.isSafeInteger(action.minEnergy) || action.minEnergy < 0 || action.minEnergy > 100))
      throw new Error('行动 ' + action.id + ' 的 minEnergy 需要 0–100 的整数');
    for (const key of ['maxEnergy','maxMood']) {
      if (action[key] !== undefined &&
          (!Number.isSafeInteger(action[key]) || action[key] < 0 || action[key] > 100))
        throw new Error('行动 ' + action.id + ' 的 ' + key + ' 需要 0–100 的整数');
    }
    if (action.audience !== undefined && !['owner', 'group', 'self'].includes(action.audience))
      throw new Error('行动 ' + action.id + ' 的 audience 只能是 owner/group/self');
    if (action.window !== undefined && (!Array.isArray(action.window) || action.window.length !== 2 ||
        !action.window.every(row => typeof row === 'string' && clock.test(row)) ||
        minuteOf(action.window[0]) >= minuteOf(action.window[1])))
      throw new Error('行动 ' + action.id + ' 的 window 需要 [起, 止] 两个 HH:MM');
    if (action.always !== undefined && typeof action.always !== 'boolean')
      throw new Error('行动 ' + action.id + ' 的 always 需要布尔值');
    if (action.emergency !== undefined && typeof action.emergency !== 'boolean')
      throw new Error('行动 ' + action.id + ' 的 emergency 需要布尔值');
  }
  const idle = value.actions.find(action => action.id === 'idle');
  if (!idle || idle.always !== true) throw new Error('actions.json 必须有一条 always:true 的 idle（永远可选）');
  return value;
}

export function validateDecay(value) {
  if (!object(value) || !Array.isArray(value.types) || value.types.length < 1 || value.types.length > 8)
    throw new Error('daytype-decay.json 需要 1–8 个 types');
  const ids = new Set(), names = new Set();
  for (const type of value.types) {
    if (!object(type) || typeof type.id !== 'string' || !type.id || ids.has(type.id) ||
        !Array.isArray(type.dayTypes) || !type.dayTypes.length ||
        !type.dayTypes.every(name => typeof name === 'string' && name) ||
        !finite(type.mood, -5, 5) || !finite(type.energy, -5, 5))
      throw new Error('daytype-decay.json 的日型档需要 id、dayTypes 与 -5–5 的每小时速率');
    ids.add(type.id);
    for (const name of type.dayTypes) {
      if (names.has(name)) throw new Error('日型 ' + name + ' 被分到多个档');
      names.add(name);
    }
    if (type.internal !== undefined && typeof type.internal !== 'boolean')
      throw new Error('daytype-decay.json 的 internal 需要布尔值');
    if (type.internal === true && (type.id !== 'none' || type.mood !== 0 || type.energy !== 0))
      throw new Error('daytype-decay.json 的内部兼容档必须是 id:none、0 速率');
  }
  if (value.fallback !== undefined && value.fallback !== 'none' && !ids.has(value.fallback))
    throw new Error('daytype-decay.json 的 fallback 必须是已定义的档 id 或 "none"');
  return value;
}
// fallback=none：未列日型不扣分，但必须留下一条可检索的日志（不是静默吞掉）。
function noteDaytypeFallback(name, table) {
  const revision = Number.isSafeInteger(table.revision) ? table.revision : 0;
  const hit = fallbackHits.get(name);
  if (hit && hit.revision === revision) return;
  const message = '[daytype] 未列日型「' + name + '」→ fallback none（daytype-decay revision ' +
    revision + '），不扣心情/精力';
  fallbackHits.set(name, {name, revision, message});
  console.warn(message);
}
export function daytypeFallbackLog() {
  return [...fallbackHits.values()].map(row => ({...row}));
}
export function clearDaytypeFallbackLog() {
  fallbackHits.clear();
}
// 数值本体一律来自 probe.json；这里只给 enabled/daytypeDecay 两个布尔开关缺省值，
// 扣分分钟数/点数/窗口/CD 频率必须由 JSON（或测试显式 override）提供，不在代码里写死。
function normalizeProbeEconomy(base, override) {
  const source = object(base) ? base : {};
  const extra = object(override) ? override : {};
  const cd = {...(object(source.interactionCd) ? source.interactionCd : {}),
    ...(object(extra.interactionCd) ? extra.interactionCd : {})};
  // 睡着筛选默认关闭（2026-12-05 主人定）：只在缺省时补 false，不把 JSON 里写下的
  // true 冲掉；显式 override 仍然优先。
  const merged = {enabled:source.enabled !== false, daytypeDecay:source.daytypeDecay !== false,
    asleepFilter:source.asleepFilter === true, ...extra, interactionCd:cd};
  if (typeof merged.enabled !== 'boolean' || typeof merged.daytypeDecay !== 'boolean' ||
      typeof merged.asleepFilter !== 'boolean')
    throw new Error('probe.json 的 economy.enabled / daytypeDecay / asleepFilter 需要布尔值');
  if (typeof cd.enabled !== 'boolean' || !Number.isSafeInteger(cd.minutes) || cd.minutes < 1 || cd.minutes > 1440 ||
      !finite(cd.mood, -20, 0) || !Number.isSafeInteger(cd.maxPerHour) || cd.maxPerHour < 1 || cd.maxPerHour > 24 ||
      !Array.isArray(cd.window) || cd.window.length !== 2 ||
      !cd.window.every(row => typeof row === 'string' && clock.test(row)) ||
      minuteOf(cd.window[0]) >= minuteOf(cd.window[1]))
    throw new Error('probe.json 缺少或写错 economy.interactionCd（enabled/minutes/mood/window/maxPerHour）');
  return merged;
}

// ── 读取与查询 ───────────────────────────────────────────────────────────
export function actionTable() { return readJson('actions', validateActions); }
let localDecay;
export function overrideDaytypes(value) {
  localDecay = value ? validateDecay(structuredClone(value)) : null;
}
export function daytypeTable() {
  const table = localDecay ?? readJson('decay', validateDecay);
  return table.types.some(type => type.internal === true)
    ? {...table, types: table.types.filter(type => type.internal !== true)}
    : table;
}
export function probeEconomy(override) {
  return normalizeProbeEconomy(readJson('probe')?.economy, override);
}

export function actions() { return actionTable().actions; }
export function actionById(id) { return actions().find(action => action.id === id) ?? null; }
export function economyIdSet() { return new Set(actions().map(action => action.id)); }
export function isEconomyAction(id) { return economyIdSet().has(id); }
export function actionDelta(action) {
  return [Number.isFinite(action?.mood) ? action.mood : 0, Number.isFinite(action?.energy) ? action.energy : 0];
}
export function shortLabel(action) { return action?.short || action?.label || action?.id || ''; }
export function minuteOfDay(at, zone = 'Asia/Shanghai') {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-GB',
    {timeZone:zone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'}));
  const parts = Object.fromEntries(formatters.get(zone).formatToParts(new Date(at))
    .map(part => [part.type, part.value]));
  return Number(parts.hour) * 60 + Number(parts.minute);
}
// 当天本地 00:00 的时间戳（保留给需要「从今天零点起算」的调用方）。
export function dayAnchor(at, zone = 'Asia/Shanghai') {
  return at - minuteOfDay(at, zone) * 60_000;
}

// 日型档：没有 dayType（离线测试/未排期）返回 null，不扣也不记日志；
// 有但未列出的走 fallback：fallback=none 时同样返回 null（不扣），并记一条日志。
export function daytypeType(dayType) {
  const name=typeof dayType==='string'?dayType:dayType?.name;
  if (typeof name !== 'string' || !name) return null;
  const table = daytypeTable();
  const hit = table.types.find(type => type.dayTypes.includes(name));
  if (hit) return hit;
  if(dayType.load==='none')return null;
  if(dayType.load)return table.types.find(type=>type.id===dayType.load)??null;
  if (table.fallback === 'none') {
    noteDaytypeFallback(name, table);
    return null;
  }
  return table.types.find(type => type.id === table.fallback) ?? null;
}

// 从 00:00 起按分钟累积：rate × (minute/60)。不是一次性扣整天。
export function daytypeLoss(name, minute, enabled = true) {
  const type = daytypeType(name);
  if (!type || !enabled) return {mood:0, energy:0, type:null, hours:0};
  const hours = Math.max(0, Math.min(1440, Number.isFinite(minute) ? minute : 0)) / 60;
  return {mood:type.mood * hours, energy:type.energy * hours, type, hours};
}

export function interactionCd(override) {
  const cd = probeEconomy(override).interactionCd;
  return {...cd, windowStart:minuteOf(cd.window[0]), windowEnd:minuteOf(cd.window[1])};
}

// 交流 CD：只看「当前这段沉默」（最近一次互动之后），每小时最多扣一次，只取最近一次
// 扣分的残留（不叠加），只在窗口内生效；窗口外视为关闭。
export function cdState({last, at, zone = 'Asia/Shanghai', rule, recovery = 120, enabled = true}) {
  if (!enabled || !rule?.enabled || !last || at - last < rule.minutes * 60_000) return {active:false, loss:0};
  const minute = minuteOfDay(at, zone);
  if (minute < rule.windowStart || minute >= rule.windowEnd) return {active:false, loss:0, outside:true};
  const step = 3_600_000 / Math.max(1, rule.maxPerHour);
  const first = last + rule.minutes * 60_000;
  let latest = null;
  // 每小时最多一格；超过 31 天不再回补（不叠加）。
  for (let charge = first, guard = 0; charge <= at && guard < 24 * 31; charge += step, guard++) {
    const atMinute = minuteOfDay(charge, zone);
    if (atMinute >= rule.windowStart && atMinute < rule.windowEnd) latest = charge;
  }
  if (latest === null) return {active:false, loss:0};
  const loss = rule.mood * 2 ** (-(at - latest) / (Math.max(15, recovery) * 60_000));
  return {active:true, loss, chargeAt:latest};
}

// ── 睡觉时段（2026-12-05 修，2026-12-05 二次调整）────────────────────────// 实机证据：注入块写「当前日程=睡觉（剩 139 分钟）」，候选里仍有
// 找主人唠两句 / 群里唠两句 / 发自拍。人睡着的时候不该出现社交、餐点这类候选。
// 判定只看当前时段的 activity（detail 里可能顺口提到"睡"，不参与判定）。
//
// 但 2026-12-05 实机又撞上另一头：摸鱼日的「赖床刷手机和纠结外卖」命中 `赖床`，
// 整段时间被当成睡着，社交候选全没了，她只能 rest/wait。所以这段逻辑改成**默认关闭**
// 的开关（data/probe.json 的 economy.asleepFilter，默认 false），代码与 asleepKeep
// 全部保留：以后真需要「睡着时只留休息/等待」再把开关打开即可。
// 开关关闭时 isAsleep() 仍然可以单独用于诊断，但任何候选筛选都不生效。
export const asleepActivity = /睡觉|睡|赖床|午睡/u;
export const asleepKeep = Object.freeze(['rest', 'idle', 'wait', 'memory.diary', 'schedule.view']);

export function isAsleep(life) {
  const activity = life?.current?.activity;
  return typeof activity === 'string' && asleepActivity.test(activity);
}

/**
 * 睡着时把候选裁到 asleepKeep。
 * enabled !== true（默认）时完全不筛：额度/时段/精力闸门怎么出就怎么出；
 * 醒着时同样原样返回（不复制数组，调用方自己决定）。
 */
export function filterAsleep(candidates, life, enabled = false) {
  const rows = Array.isArray(candidates) ? candidates : [];
  if (enabled !== true || !isAsleep(life)) return rows;
  return rows.filter(row => asleepKeep.includes(row?.id));
}

// 开关的唯一读取口：data/probe.json 的 economy.asleepFilter（默认 false）。
// 与 economy 其它开关一样按 mtime 缓存，改 JSON 后下一条消息生效，不需要重启。
export function asleepFilterEnabled(override) {
  return probeEconomy(override).asleepFilter === true;
}

// 候选：限额用完的直接消失；时段条件不满足的也消失；idle 永远可选。
// 精力闸门（2026-12-05）：精力低于表级 energyFloor 时只留 always:true 的 idle；
// 每项还可以用 minEnergy 单独设下限（社交 20、餐点 0），低于下限的项从候选消失。
// 睡觉闸门（2026-12-05，默认关闭）：只有 asleepFilter=true 且当前活动是睡觉时，
// 才把候选裁到 asleepKeep；默认 false 时这一段完全不生效。
// slotMinutes 是经济决策节拍（同一会话每小时最多开一次菜单，见 actions.json 的说明）。
export function economyCandidates({life, used = {}, slotUsed = {}, hourUsed = {}, slotLabel = '',
  lastAt = 0, at = 0, table = actionTable(), exclude = [], asleepFilter = false}) {
  const slotMs = (table.slotMinutes ?? 0) * 60_000;
  const open = !slotMs || !lastAt || at - lastAt >= slotMs;
  const asleep = asleepFilter === true && isAsleep(life);
  const skip = new Set(Array.isArray(exclude) ? exclude : []);
  const minute = Number.isFinite(life?.minute) ? life.minute : minuteOfDay(at, life?.zone ?? 'Asia/Shanghai');
  const energy = Number.isFinite(life?.energy) ? Math.max(0, Math.min(100, life.energy)) : null;
  const mood = Number.isFinite(life?.mood?.valence) ? Math.round(life.mood.valence * 50 + 50) : null;
  const floor = Number.isSafeInteger(table.energyFloor) ? table.energyFloor : 10;
  const eligible = (action, emergencyOnly = false) => {
    if (emergencyOnly && action.emergency !== true) return false;
    if (skip.has(action.id)) return false;
    if (asleep && !asleepKeep.includes(action.id)) return false;
    if (action.always !== true && energy !== null) {
      // 极端低状态的求助/垫口是保命通道，允许穿过表级 energyFloor；
      // 普通经济行动仍受精力闸门限制。
      const rescue = action.emergency === true;
      if (!rescue && energy < floor) return false;
      if (!rescue && Number.isFinite(action.minEnergy) && energy < action.minEnergy) return false;
    }
    if (action.always !== true && Number.isFinite(action.maxEnergy) && energy !== null && energy > action.maxEnergy)
      return false;
    if (action.always !== true && Number.isFinite(action.maxMood) && mood !== null && mood > action.maxMood)
      return false;
    if (action.slotLimits) {
      const cap = action.slotLimits[slotLabel] ?? action.limit;
      if (cap - Math.max(0, Math.trunc(slotUsed[action.id] ?? 0)) <= 0) return false;
      if (Number.isSafeInteger(action.hourlyLimit) &&
          Math.max(0, Math.trunc(hourUsed[action.id] ?? 0)) >= action.hourlyLimit) return false;
    } else {
      const group = typeof action.slotGroup === 'string' ? action.slotGroup : '';
      const count = group
        ? Math.max(0, Math.trunc(slotUsed[group] ?? 0))
        : Math.max(0, Math.trunc(used[action.id] ?? 0));
      const cap = group ? action.slotLimit : action.limit;
      if (cap - count <= 0) return false;
    }
    if (Array.isArray(action.window)) {
      const from = minuteOf(action.window[0]), to = minuteOf(action.window[1]);
      if (minute < from || minute > to) return false;
    }
    return true;
  };
  const rowsOf = list => list.map(action => {
    if (action.slotLimits) {
      const cap = action.slotLimits[slotLabel] ?? action.limit;
      const count = Math.max(0, Math.trunc(slotUsed[action.id] ?? 0));
      return {...action, remaining:cap - count, delta:actionDelta(action), reset:'本时段'};
    }
    const group = typeof action.slotGroup === 'string' ? action.slotGroup : '';
    const count = group
      ? Math.max(0, Math.trunc(slotUsed[group] ?? 0))
      : Math.max(0, Math.trunc(used[action.id] ?? 0));
    const cap = group ? action.slotLimit : action.limit;
    return {...action, remaining:cap - count, delta:actionDelta(action),
      reset:group ? '本时段' : (table.reset ?? '次日 00:00')};
  });
  // 60 分钟经济槽位关闭时，不放开普通社交/餐点，只给极端低状态的
  // “找主人诉苦 / 垫一口”留一个求助窗口，避免只能休息/等待的死循环。
  if (!open) {
    const rescue = rowsOf(table.actions.filter(action => eligible(action,true)));
    if (rescue.length)
      return {open:true, actions:rescue, used, lastAt, table, asleep,
        asleepFilter:asleepFilter === true, emergencyOnly:true};
    return {open:false, actions:[], used, lastAt, asleep, asleepFilter:asleepFilter === true};
  }
  const rows = rowsOf(table.actions.filter(action => eligible(action)));
  return {open:true, actions:rows, used, lastAt, table, asleep, asleepFilter:asleepFilter === true};
}

// 一屏经济状态：候选、今日剩余、日型速率、两路交流 CD。供注入块与模拟器共用。
export function economySnapshot({life, at, used = {}, slotUsed = {}, hourUsed = {}, slotLabel = '', lastAt = 0, contacts = {}, recovery = 120,
  zone = life?.zone ?? 'Asia/Shanghai', override, table = actionTable(), exclude = []} = {}) {
  const probe = probeEconomy(override);
  const blocked = Array.isArray(exclude) ? [...exclude] : [];
  // 睡着筛选默认关闭：关闭时 asleep 恒为 false，候选只受额度/时段/精力闸门影响。
  const asleepFilter = probe.asleepFilter === true;
  const asleep = asleepFilter && isAsleep(life);
  const view = probe.enabled ? economyCandidates({life, used, slotUsed, hourUsed, slotLabel, lastAt, at, table, exclude:blocked, asleepFilter})
    : {open:false, actions:[], used, lastAt, table, asleep, asleepFilter};
  const decay = daytypeLoss(life?.day?.dayType, life?.minute, probe.daytypeDecay);
  const rule = interactionCd(override);
  const cd = {};
  for (const key of ['owner', 'group']) {
    const last = Number.isFinite(contacts[key]) ? contacts[key] : null;
    const state = cdState({last, at, zone, rule, recovery, enabled:probe.enabled && rule.enabled});
    cd[key] = {last, silenceMin:last ? (at - last) / 60_000 : null,
      loss:probe.enabled ? state.loss : 0, active:state.active};
  }
  const energy = Number.isFinite(life?.energy) ? Math.max(0, Math.min(100, life.energy)) : null;
  return {...view, probe, decay, cd, rule, zone, at, energy, excluded:blocked, asleep, slotUsed, slotLabel,
    dayType:life?.day?.dayType?.name ?? ''};
}

// 注入块文案：今日剩余额度、每项 delta、下回合预测（本时衰减速率 + 交流 CD 状态）。
// 2026-12-05 加精力闸门提示（精力<20 不做社交；<10 只剩休息/等待），行变长后由
// probe.json 的 caps.economy=200 与 maxChars=950 兜住。
export function economyLine(snapshot, {table = actionTable()} = {}) {
  if (!snapshot) return '';
  if (snapshot.probe?.enabled === false) return '经济已关闭（data/probe.json economy.enabled=false）';
  const used = snapshot.used ?? {};
  // 执行层接不上的行动（excluded）不占额度行，也不出现在「每项」里，避免菜单外仍显示可用。
  const excluded = new Set(Array.isArray(snapshot.excluded) ? snapshot.excluded : []);
  // 只有「开关打开 + 确实判定为睡着」时才裁额度行；默认关闭时这一段不生效，
  // 经济行也不会再出现「（睡着，只留休息/等待）」。
  const asleep = snapshot.asleep === true && snapshot.asleepFilter === true;
  const visible = table.actions.filter(action => !excluded.has(action.id) &&
    (!asleep || asleepKeep.includes(action.id)));
  const rowById = new Map((snapshot.actions ?? []).map(row => [row.id,row]));
  const quota = visible.filter(action => !action.always)
    .map(action => {
      const row = rowById.get(action.id);
      const group = typeof action.slotGroup === 'string' ? action.slotGroup : '';
      const cap = action.slotLimits
        ? (action.slotLimits[snapshot.slotLabel] ?? action.limit)
        : (group ? action.slotLimit : action.limit);
      const left = row?.remaining ?? Math.max(0, cap -
        (action.slotLimits ? (snapshot.slotUsed?.[action.id] ?? 0)
          : group ? (snapshot.slotUsed?.[group] ?? 0) : (used[action.id] ?? 0)));
      return shortLabel(action) + left + '/' + cap;
    })
    .join(' ') || '无';
  const floor = Number.isSafeInteger(table.energyFloor) ? table.energyFloor : 10;
  const socialMin = table.actions.reduce((min, action) =>
    action.always !== true && Number.isFinite(action.minEnergy) && action.minEnergy > 0
      ? Math.min(min, action.minEnergy) : min, Infinity);
  const gateNote = asleep || !Number.isFinite(socialMin) ? '' : '；精力<' + socialMin + ' 不做社交';
  const energy = Number.isFinite(snapshot.energy) ? Math.round(snapshot.energy) : null;
  let state = '';
  if (energy !== null) {
    const social = Number.isFinite(socialMin) && energy >= socialMin;
    state = '精力 ' + energy + '/100' + (asleep ? '（睡着，只留休息/等待）'
      : energy < floor ? '（只剩休息/等待）' : social ? '' : '（社交已锁）');
  } else if (asleep) {
    state = '睡着（只留休息/等待）';
  }
  if (snapshot.open === false)
    return '经济 ' + (state ? state + '｜' : '') + '本轮不开菜单（每 ' + (table.slotMinutes ?? 0) +
      ' 分钟一次）｜今日剩余（剩余/上限） ' + quota + gateNote;
  const groups = new Map();
  for (const action of visible) {
    const key = (action.group || shortLabel(action)) + ' ' + signed(action.mood) + '／' + signed(action.energy);
    groups.set(key, true);
  }
  const deltas = [...groups.keys()].join('、');
  const rate = snapshot.decay?.type
    ? snapshot.decay.type.label.replace(/（.*$/u, '') + ' ' + signed(snapshot.decay.type.mood) + '／' +
      signed(snapshot.decay.type.energy) + ' 每小时'
    : '无日型（不衰减）';
  const cd = ['owner', 'group'].map(key => {
    const row = snapshot.cd?.[key];
    const name = key === 'owner' ? '主人' : '群';
    if (!row) return name + ' 无记录';
    const loss = row.loss < 0 ? '（' + signed(row.loss) + '）' : '';
    if (row.silenceMin === null) return name + ' 无记录' + loss;
    return name + ' ' + Math.floor(row.silenceMin) + ' 分' + loss;
  }).join('、');
  return ['经济 ' + (state ? state + '｜' : '') + '今日剩余（剩余/上限） ' + quota, '每项 ' + deltas + gateNote,
    '本时 ' + rate, '交流 ' + cd].join('｜');
}
