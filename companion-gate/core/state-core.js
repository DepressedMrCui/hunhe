import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync,
  writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { openLife } from '../providers/life.js';

// ── 0.2.0-test.12 基础层：装配、记账、快照 ────────────────────────────────
// 这是五层分工里的第①层，只做“把已有模块的输出接起来”，不重写任何数值公式：
//   时基/日程/事件 ← providers/life.js 的 at()（内部走 features/schedule-mood.js）
//   反馈           ← core/state-writes.js 的 affect()（内部读 feedback 事件）
//   周期扣分       ← providers/pressure.js 的 modify()
//
// baseline 的三项用“消融法”拆分：用同一份 life 配置分别构造
//   ① 去掉全部时段/事件/故事/日型（只剩昼夜节律）
//   ② 保留时段/日型、去掉事件/故事
// 两个变体与原始 life 走的是同一个 at()，三项差值相加必定回到 life.at()，
// 因此这里没有复制 moodFromSchedule()/influence() 的任何一行公式。
//
// settle 只把一回合的 delta 追加成 JSONL 回执；before 取该时刻的装配快照，
// 不回灌模块，避免与 state-writes 已经落账的 feedback 重复计分。回执是账本，
// 不是第二套状态引擎；接线（host/probe.js 调用 settle）是另一个任务。
//
// money / intimacy 是四元组占位，结构固定为 null，道具/12区插件接入后填。

const schemaVersion = 1;
const defaultStateDir = () => join(process.env.DSH_HOME ?? join(homedir(), '.dsh'),
  'companion-gate-test', 'state');

// ── 状态修正基准（2026-12-05 主人授权，scripts/reset-state.js 写入）─────────
// 修正量存在账本同级的 state-correction.json 里，不进 data/probe.json：
// probe.json 是随包分发的配置，把实机状态写进去会污染另一份副本（源码/安装）与它自己的
// 离线测试；state 目录本来就是「这台实机的当前值」，放这里才符合五层分工。
// 形状：{mood, energy, at, note}，都是整数点偏移；缺省/写坏/为 0 时视为没有修正。
export const correctionFileName = 'state-correction.json';
export function stateCorrectionFile(stateDir) {
  return join(stateDir, correctionFileName);
}
export function readStateCorrection(stateDir) {
  let raw;
  try { raw = JSON.parse(readFileSync(stateCorrectionFile(stateDir), 'utf8').replace(/^\uFEFF/u, '')); }
  catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const mood = Number.isFinite(raw.mood) ? Math.round(raw.mood) : 0;
  const energy = Number.isFinite(raw.energy) ? Math.round(raw.energy) : 0;
  if (Math.abs(mood) > 100 || Math.abs(energy) > 100 || (!mood && !energy)) return null;
  return {
    mood,
    energy,
    at: typeof raw.at === 'string' ? raw.at : '',
    note: typeof raw.note === 'string' ? raw.note : '',
  };
}
// 原子写：先写临时文件再 rename，正在跑的进程不会读到半份 JSON。
export function writeStateCorrection(stateDir, value) {
  mkdirSync(stateDir, { recursive:true });
  const file = stateCorrectionFile(stateDir);
  const draft = file + '.' + process.pid + '.tmp';
  try {
    writeFileSync(draft, JSON.stringify(value, null, 2) + '\n', 'utf8');
    renameSync(draft, file);
  } finally {
    try { unlinkSync(draft); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return file;
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const whole = value => {
  const rounded = Math.round(Number.isFinite(value) ? value : 0);
  return rounded === 0 ? 0 : rounded;
};
const clampPoints = value => {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return whole(clamped);
};
const safeRole = value => {
  const text = [...String(value ?? 'unknown')]
    .map(char => /[\p{L}\p{N}._-]/u.test(char) ? char : '_').join('').slice(0, 48);
  return text || 'unknown';
};

// 与 gamePoints()/pressure.modify() 相同的换算：mood 的 0–100 点 = valence*50+50。
// 这里只做单位换算，不对数值做任何缩放或钳制。
const points = state => ({
  mood: (Number.isFinite(state?.mood?.valence) ? state.mood.valence : 0) * 50 + 50,
  energy: Number.isFinite(state?.energy) ? state.energy : 0,
});
const validState = state => state && state.mood && Number.isFinite(state.mood.valence) &&
  Number.isFinite(state.energy);

function resolveAt(value, now) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : now();
  if (typeof value === 'number') return Number.isFinite(value) ? value : now();
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : now();
  }
  return now();
}

// 消融变体只改 day 配置的“有没有这一层”，公式仍由 providers/life.js 执行。
const variantDay = (day, keep) => {
  if (!day || typeof day !== 'object') return {items:[]};
  const copy = {...day};
  copy.items = keep.items && Array.isArray(day.items) ? day.items.map(row => ({...row})) : [];
  copy.events = keep.events && Array.isArray(day.events) ? day.events.map(row => ({...row})) : [];
  copy.stories = keep.stories && Array.isArray(day.stories) ? day.stories.map(row => ({...row})) : [];
  if (!keep.dayType) {
    delete copy.dayType;
    delete copy.affect;
  }
  return copy;
};
const variantConfig = (settings, keep) => {
  const config = {...settings, dates:{}};
  config.defaultDay = variantDay(settings.defaultDay, keep);
  for (const [date, day] of Object.entries(settings.dates ?? {}))
    config.dates[date] = variantDay(day, keep);
  return config;
};
const buildVariant = (life, keep, multipliers) => {
  const options = {lifeConfig: variantConfig(life.settings(), keep)};
  if (multipliers !== undefined) options.multipliers = multipliers;
  return openLife(options);
};

// 把浮点拆分补成整数，余数给绝对值最大的一项；保证拆分后的和严格等于目标值。
const splitWhole = (target, values) => {
  const rounded = values.map(whole);
  const difference = whole(target) - rounded.reduce((total, value) => total + value, 0);
  if (difference) {
    let index = 0;
    for (let cursor = 1; cursor < values.length; cursor++)
      if (Math.abs(values[cursor]) > Math.abs(values[index])) index = cursor;
    rounded[index] += difference;
  }
  return rounded;
};

const normalizeDelta = delta => {
  const row = delta && typeof delta === 'object' ? delta : {};
  const mood = Number.isFinite(row.mood) ? row.mood : 0;
  const energy = Number.isFinite(row.energy) ? row.energy : 0;
  const applied = {
    layer: typeof row.layer === 'string' && row.layer ? row.layer : 'unknown',
    source: typeof row.source === 'string' && row.source ? row.source : 'unknown',
    mood, energy,
  };
  if (!Number.isFinite(row.mood) || !Number.isFinite(row.energy)) applied.missing = true;
  return applied;
};

function readLedger(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { text = ''; }
  const rows = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* 坏行跳过，账本继续可读 */ }
  }
  return {text, rows};
}

// 账本按天轮转（2026-12-05）：文件名带本地日期，跨天自动换文件。
const dateFormatters = new Map();
const localDate = (atMs, zone = 'Asia/Shanghai') => {
  if (!dateFormatters.has(zone))
    dateFormatters.set(zone, new Intl.DateTimeFormat('sv-SE', {timeZone:zone, dateStyle:'short'}));
  return dateFormatters.get(zone).format(new Date(atMs));
};
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : null;
const fileDate = file => {
  const match = /-(\d{4}-\d{2}-\d{2})\.jsonl$/u.exec(file);
  return match ? match[1] : null;
};

export function openStateCore(options = {}) {
  const life = options.life ?? null;
  const writes = options.writes ?? null;
  const pressure = options.pressure ?? null;
  const stateDir = options.stateDir ?? defaultStateDir();
  // 账本按天轮转用生活时区；没传时从 life 配置取，最后才回退上海。
  let zone = options.zone;
  if (!zone) {
    try { zone = life?.settings?.().timeZone; } catch { zone = null; }
  }
  zone = zone ?? 'Asia/Shanghai';
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const defaults = {
    roleId: options.roleId ?? null,
    conversationKey: options.conversationKey ?? null,
  };

  // 两个消融变体在装配时就建好；config 本身不随时间变化，跨午夜也不用重建。
  let variants = null;
  try {
    if (life && typeof life.at === 'function' && typeof life.settings === 'function')
      variants = {
        hourly: buildVariant(life, {items:false, events:false, stories:false, dayType:false}, options.multipliers),
        schedule: buildVariant(life, {items:true, events:false, stories:false, dayType:true}, options.multipliers),
      };
  } catch { variants = null; }

  // 状态修正源：默认每次快照都读 <stateDir>/state-correction.json（账本同级），
  // 脚本/面板改完下一个心跳生效；测试或宿主也可以直接传对象/函数覆盖。
  // 走文件时把「读到什么 / 从哪读」记成一行日志：main 与 game 两个实例各自打一行，
  // DSH_HOME / stateDir 解析不一致时能直接看出路径对不上（重启后 grep correction 即可）。
  const correctionPath = stateCorrectionFile(stateDir);
  const correctionLogPath = resolve(correctionPath);
  const correctionLog = typeof options.log === 'function' ? options.log : () => {};
  let correctionLogLine = '';
  const reportCorrection = value => {
    const line = value
      ? '[state-core] correction loaded mood=' + Math.round(value.mood) + ' energy=' + Math.round(value.energy) +
        ' path=' + correctionLogPath
      : '[state-core] correction none path=' + correctionLogPath;
    if (line === correctionLogLine) return;   // 同一实例同一结果只打一次，避免每个心跳刷屏
    correctionLogLine = line;
    try { correctionLog(line); } catch { /* 日志失败不影响快照 */ }
  };
  const correctionFromFile = options.correction === undefined;
  const correctionOf = typeof options.correction === 'function' ? options.correction
    : options.correction && typeof options.correction === 'object' ? () => options.correction
      : () => readStateCorrection(stateDir);
  const readCorrection = () => {
    const value = correctionOf();
    if (correctionFromFile) reportCorrection(value);
    return value;
  };
  // 启动即读一次：挂载时就能看到两个实例各自尝试的路径（文件不存在则 correction none）。
  if (correctionFromFile) {
    try { readCorrection(); } catch { reportCorrection(null); }
  }

  const identityOf = input => ({
    roleId: input?.roleId ?? defaults.roleId ?? null,
    conversationKey: input?.conversationKey ?? defaults.conversationKey ?? null,
  });

  const ledgerKey = (roleId, conversationKey) =>
    safeRole(roleId) + '-' + digest(conversationKey ?? '').slice(0, 16) + '-';
  const ledgerPath = (roleId, conversationKey, date) => join(stateDir,
    ledgerKey(roleId, conversationKey) + date + '.jsonl');
  // 同一个对话的所有按天账本（含旧版无日期的单文件，便于升级后继续读）。
  const ledgerFiles = (roleId, conversationKey) => {
    const key = ledgerKey(roleId, conversationKey);
    const legacy = key.slice(0, -1) + '.jsonl';
    try {
      return readdirSync(stateDir)
        .filter(name => name.endsWith('.jsonl') && (name.startsWith(key) || name === legacy))
        .sort().map(name => join(stateDir, name));
    } catch { return []; }
  };

  // 只读装配：life.at() → pressure.modify() → writes.affect()，与 integrated.js 同序。
  // 压力先作用于底层并守 20 地板，feedback 最后加回，避免白天增益被地板吃掉。
  // 任何一层拿不到都只把该层记 0 + missing，不抛错。
  function snapshot(input = {}) {
    const {roleId, conversationKey} = identityOf(input);
    const atMs = resolveAt(input.at, now);
    const at = new Date(atMs).toISOString();

    let base = null;
    try {
      if (!life || typeof life.at !== 'function') throw new Error('missing_life');
      base = life.at(new Date(atMs));
      if (!validState(base)) throw new Error('invalid_life');
    } catch { base = null; }

    let hourly = {mood:0, energy:0, missing:true};
    let schedule = {mood:0, energy:0, missing:true};
    let events = {mood:0, energy:0, missing:true};
    if (base) {
      const total = points(base);
      let decomposed = false;
      if (variants) {
        try {
          const pure = points(variants.hourly.at(new Date(atMs)));
          const routine = points(variants.schedule.at(new Date(atMs)));
          hourly = {mood:pure.mood, energy:pure.energy};
          schedule = {mood:routine.mood - pure.mood, energy:routine.energy - pure.energy};
          events = {mood:total.mood - routine.mood, energy:total.energy - routine.energy};
          decomposed = true;
        } catch { decomposed = false; }
      }
      // 拆不开时把 life.at() 全量记到 hourly，另两项记 0 + missing；
      // 这样三项合计仍等于 life.at()，settle 的 before 不会因诊断字段失真。
      if (!decomposed) {
        hourly = {mood:total.mood, energy:total.energy, fallback:true};
        schedule = {mood:0, energy:0, missing:true};
        events = {mood:0, energy:0, missing:true};
      }
    }

    // 18:00 前：pressure 先压底层并守 20 地板，feedback 最后加回。
    // 18:00 后：pressure 的晚间恢复必须从“已经包含 feedback 的当前状态”起算，
    // 否则会从原始 base 重新开始，出现 18:00 硬跳到 67 的断层。
    const evening = Number(base?.minute) >= 18 * 60;
    let feedback = {mood:0, energy:0, missing:true};
    let pressureDelta = {mood:0, energy:0, missing:true};
    const feedbackApplied = base && base.offsets !== undefined;
    const pressureApplied = base && base.pressure !== undefined;
    const applyFeedback = input => {
      if (!input || !writes || feedbackApplied || typeof writes.affect !== 'function') return input;
      try {
        const next = writes.affect(input, atMs);
        if (!validState(next)) throw new Error('invalid_affect');
        const after = points(next), before = points(input);
        feedback = {mood:after.mood - before.mood, energy:after.energy - before.energy};
        return next;
      } catch {
        feedback = {mood:0, energy:0, missing:true};
        return input;
      }
    };
    const applyPressure = input => {
      if (!input || !pressure || pressureApplied || typeof pressure.modify !== 'function' || !life)
        return input;
      try {
        const next = pressure.modify(input, atMs, life);
        if (!validState(next)) throw new Error('invalid_pressure');
        const after = points(next), before = points(input);
        pressureDelta = {mood:after.mood - before.mood, energy:after.energy - before.energy};
        return next;
      } catch {
        pressureDelta = {mood:0, energy:0, missing:true};
        return input;
      }
    };
    let affected = base;
    if (evening) {
      affected = applyFeedback(affected);
      affected = applyPressure(affected);
    } else {
      affected = applyPressure(affected);
      affected = applyFeedback(affected);
    }
    const finalState = affected;

    const finalPoints = finalState ? points(finalState) : {mood:0, energy:0};
    const basePoints = base ? points(base) : {mood:0, energy:0};
    // 主人授权的状态修正（scripts/reset-state.js 写进 <stateDir>/state-correction.json）：
    // 只加在压力层之后做一次偏移，不改日程/故事/反馈，也不冻结数值；
    // 缺省、写坏或为 0 时 correction 为 null，快照与原来逐点一致。
    let correction = null;
    try {
      const value = readCorrection();
      if (value && Number.isFinite(value.mood) && Number.isFinite(value.energy)) {
        const moodShift = Math.round(value.mood), energyShift = Math.round(value.energy);
        if (moodShift || energyShift) correction = {
          mood:moodShift, energy:energyShift,
          at:typeof value.at === 'string' ? value.at : '',
          note:typeof value.note === 'string' ? value.note : '',
        };
      }
    } catch { correction = null; }
    const mood = clampPoints((Number.isFinite(finalPoints.mood) ? finalPoints.mood : 0) + (correction?.mood ?? 0));
    const energy = clampPoints((Number.isFinite(finalPoints.energy) ? finalPoints.energy : 0) + (correction?.energy ?? 0));

    // baseline 先补成整数（和 = life.at() 取整），drivers 再按终值补余数。
    const [hourlyMood, scheduleMood, eventsMood] = splitWhole(clampPoints(basePoints.mood),
      [hourly.mood, schedule.mood, events.mood]);
    const [hourlyEnergy, scheduleEnergy, eventsEnergy] = splitWhole(clampPoints(basePoints.energy),
      [hourly.energy, schedule.energy, events.energy]);

    const parts = [hourlyMood, scheduleMood, eventsMood, whole(feedback.mood), whole(pressureDelta.mood)];
    const energies = [hourlyEnergy, scheduleEnergy, eventsEnergy, whole(feedback.energy), whole(pressureDelta.energy)];
    if (correction) { parts.push(whole(correction.mood)); energies.push(whole(correction.energy)); }
    // 舍入余数落到最后真正生效的一层：有修正落修正，否则有压力落压力，再否则落反馈/事件。
    const preference = correction ? parts.length - 1 : !pressureDelta.missing ? 4 : !feedback.missing ? 3 : 2;
    const moodGap = mood - parts.reduce((total, value) => total + value, 0);
    const energyGap = energy - energies.reduce((total, value) => total + value, 0);
    if (moodGap) parts[preference] += moodGap;
    if (energyGap) energies[preference] += energyGap;

    const baseline = {
      hourly: {...hourly, mood:hourlyMood, energy:hourlyEnergy},
      schedule: {...schedule, mood:scheduleMood, energy:scheduleEnergy},
      events: {...events, mood:eventsMood, energy:eventsEnergy},
    };
    const driver = (layer, source, index, missing) => ({
      layer, source, mood:parts[index], energy:energies[index],
      ...(missing ? {missing:true} : {}),
    });
    const drivers = [
      driver('inherent', 'providers/life.js#at/hours', 0, hourly.missing),
      driver('inherent', 'features/schedule-mood.js#schedule', 1, schedule.missing),
      driver('inherent', 'features/schedule-mood.js#events', 2, events.missing),
      driver('feedback', 'core/state-writes.js#feedback', 3, feedback.missing),
      driver('inherent', 'providers/pressure.js#cycle', 4, pressureDelta.missing),
    ];
    // 修正只在真有时才出现在 drivers 里：没有修正时快照结构与原来完全一致。
    if (correction) drivers.push(driver('correction', 'state/state-correction.json#correction', 5, false));

    return {
      mood,
      energy,
      // 修正前的装配值（压力/反馈之后、状态修正之前）。面板手动校正要用它算偏移：
      // 目标 - raw = 新修正；不能用 mood - correction，因为 mood 已被 clamp 过。
      raw:{mood:clampPoints(Number.isFinite(finalPoints.mood) ? finalPoints.mood : 0),
        energy:clampPoints(Number.isFinite(finalPoints.energy) ? finalPoints.energy : 0)},
      // 道具/12区插件接入后填：money 由道具账本提供，intimacy 由 12 区关系插件提供。
      money: null,
      intimacy: null,
      // 本次快照生效的修正偏移（null = 没有修正）。便于面板/脚本对账，不参与任何公式。
      correction: correction ? {...correction} : null,
      baseline,
      drivers,
      at,
      roleId,
      conversationKey,
    };
  }

  // 一回合落账：before 取当期装配快照，after 先做加法再 clamp/取整；
  // 回执追加到 <roleId>-<conversationKey 哈希>-YYYY-MM-DD.jsonl（按结算时刻的本地日期），
  // 同一 turnId 跨天也幂等返回最早那张回执。
  function settle(input = {}) {
    const {roleId, conversationKey} = identityOf(input);
    const turnId = typeof input.turnId === 'string' ? input.turnId.trim() : '';
    const atMs = resolveAt(input.at, now);
    const at = new Date(atMs).toISOString();
    if (!turnId)
      return {ok:false, error:'missing_turn', turnId:null, before:null, after:null, applied:[], receiptId:null};
    if (input.deltas !== undefined && !Array.isArray(input.deltas))
      return {ok:false, error:'invalid_deltas', turnId, before:null, after:null, applied:[], receiptId:null};

    const applied = (input.deltas ?? []).map(normalizeDelta);
    const current = snapshot({roleId, conversationKey, at:atMs});
    const before = {mood:current.mood, energy:current.energy};
    const sum = applied.reduce((total, row) => ({
      mood:total.mood + row.mood,
      energy:total.energy + row.energy,
    }), {mood:0, energy:0});
    // 先算原始和，再 clamp 到 0–100，最后取整（验收④的口径）。
    const after = {mood:clampPoints(before.mood + sum.mood), energy:clampPoints(before.energy + sum.energy)};
    const receiptId = 'rcpt_' + digest([roleId, conversationKey, turnId]).slice(0, 24);
    const fingerprint = digest([at, applied]);
    const date = localDate(atMs, zone);
    const file = ledgerPath(roleId, conversationKey, date);
    // 幂等检查覆盖该对话的全部按天账本：跨午夜重放同一条 turnId 不会写进第二天。
    let existing = null;
    for (const path of [file, ...ledgerFiles(roleId, conversationKey).filter(path => path !== file)]) {
      existing = readLedger(path).rows.find(row => row && row.turnId === turnId) ?? null;
      if (existing) break;
    }
    if (existing) {
      const same = (existing.fingerprint ?? digest([existing.at, existing.applied])) === fingerprint;
      if (same) return {ok:true, turnId, before:existing.before, after:existing.after,
        applied:existing.applied, receiptId:existing.receiptId ?? receiptId, repeated:true};
      // 同一 turnId 换了内容：明确拒绝，不覆盖第一张回执。
      return {ok:false, error:'turn_conflict', turnId, before:existing.before, after:existing.after,
        applied:existing.applied, receiptId:existing.receiptId ?? receiptId, repeated:true};
    }

    const row = {
      schema:schemaVersion,
      receiptId,
      turnId,
      at,
      before,
      after,
      applied,
      roleId,
      conversationKey,
      fingerprint,
    };
    try {
      mkdirSync(stateDir, {recursive:true});
      const {text} = readLedger(file);
      const prefix = text && !text.endsWith('\n') ? '\n' : '';
      appendFileSync(file, prefix + JSON.stringify(row) + '\n', 'utf8');
    } catch {
      return {ok:false, error:'receipt_write_failed', turnId, before, after, applied, receiptId};
    }
    return {ok:true, turnId, before, after, applied, receiptId, repeated:false};
  }

  // 逻辑层按 turnId 对账；显式传身份时只读对应账本，否则扫描 state 目录下所有
  // .jsonl（文件名排序保证可重复）。账本按天轮转后：
  //   receipt({turnId})                 单条（跨天文件里找）
  //   receipt({from,to}) / {date}       日期范围内的全部回执，按 at 排序
  //   receipt({turnId,from,to})         先按范围收窄，再取该 turnId
  function receipt(input = {}) {
    const spec = typeof input === 'string' ? {turnId:input} : (input ?? {});
    const turnId = typeof spec.turnId === 'string' ? spec.turnId.trim() : '';
    const from = validDate(spec.from), to = validDate(spec.to), date = validDate(spec.date);
    const ranged = Boolean(from || to || date);
    if (!turnId && !ranged) return null;
    const targeted = spec.roleId != null && spec.conversationKey != null;
    const {roleId, conversationKey} = identityOf(spec);
    let files;
    if (targeted) files = ledgerFiles(roleId, conversationKey);
    else {
      if (!existsSync(stateDir)) return turnId ? null : [];
      try {
        files = readdirSync(stateDir).filter(name => name.endsWith('.jsonl'))
          .sort().map(name => join(stateDir, name));
      } catch { return turnId ? null : []; }
    }
    const within = file => {
      if (!ranged) return true;
      const day = fileDate(file);
      if (!day) return false;                 // 旧版无日期文件无法证明在范围内
      if (date) return day === date;
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    };
    const rows = [];
    for (const file of files) {
      if (!within(file)) continue;
      for (const row of readLedger(file).rows) {
        if (!row || (turnId && row.turnId !== turnId)) continue;
        rows.push(row);
      }
    }
    rows.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
    return turnId ? rows[0] ?? null : rows;
  }

  return {snapshot, settle, receipt};
}

// 便捷入口：每次调用独立装配一个实例；要复用同一份 life 消融变体时用 openStateCore()。
// 依赖（life/writes/pressure/stateDir）与调用参数放在同一个对象里。
export function snapshot(options = {}) {
  return openStateCore(options).snapshot(options);
}
export function settle(options = {}) {
  return openStateCore(options).settle(options);
}
export function receipt(options = {}) {
  return openStateCore(options).receipt(options);
}
