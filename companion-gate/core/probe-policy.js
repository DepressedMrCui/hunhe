import { readFileSync } from 'node:fs';
import { normalizeMultipliers } from '../features/multipliers.js';
import { economyLine } from './economy.js';

const base = JSON.parse(readFileSync(new URL('../data/probe.json', import.meta.url), 'utf8'));
// 乘数是探针配置的一部分，但只读、且每次结算都要取最新值；单独做轻量合并，
// 避免为了两个数字反复跑整份 probeOptions 校验。
export function probeMultipliers(input = {}) {
  return normalizeMultipliers({...base.multipliers, ...input?.multipliers});
}
export function probeOptions(input = {}) {
  const options = { ...base, ...input, caps: { ...base.caps, ...input.caps } };
  for (const [key, min] of Object.entries({graceMs:0,periodMs:1,pollMs:1,timeoutMs:1,replyTimeoutMs:1,turnStartMs:1,groupActiveMs:1,maxChars:160,actionMaxSteps:1})) {
    if (!Number.isSafeInteger(options[key]) || options[key] < min || options[key] > 2147483647)
      throw new Error('探针配置无效 ' + key);
  }
  if (options.actionMaxSteps > 32) throw new Error('探针配置无效 actionMaxSteps');
  if (!Array.isArray(options.restPeriods) || !options.restPeriods.includes(1) ||
      options.restPeriods.some(n => !Number.isSafeInteger(n) || n < 1 || n > 96)) throw new Error('restPeriods 无效');
  for (const name of Object.keys(base.caps)) {
    if (!Number.isSafeInteger(options.caps[name]) || options.caps[name] < 0) throw new Error('探针块预算无效 ' + name);
  }
  // `identity` is the text, the switch is `identityEnabled`; both a boolean
  // `identity` (legacy shorthand for off) and an explicit switch are accepted.
  if (typeof options.identity !== 'string' && typeof options.identity !== 'boolean')
    throw new Error('探针身份配置无效 identity');
  if (options.identityEnabled !== undefined && typeof options.identityEnabled !== 'boolean')
    throw new Error('探针身份开关无效 identityEnabled');
  if (options.gameMode !== undefined && typeof options.gameMode !== 'boolean' ||
      options.gameSessionId !== undefined && (typeof options.gameSessionId !== 'string' ||
        options.gameSessionId.length > 160 || /[\s\u0000-\u001f]/u.test(options.gameSessionId)))
    throw new Error('请填写独立游戏会话 ID');
  if (options.actionSessionId !== undefined && (typeof options.actionSessionId !== 'string' ||
      options.actionSessionId.length > 160 || /[\s\u0000-\u001f]/u.test(options.actionSessionId)))
    throw new Error('请填写独立行动会话 ID');
  if (options.actionPersonaFile !== undefined && (typeof options.actionPersonaFile !== 'string' ||
      options.actionPersonaFile.length > 1000))
    throw new Error('行动会话人格文件路径无效');
  if (options.talkGroup === undefined) options.talkGroup = 'group:1137583731';
  if (options.talkGroup !== undefined) {
    if (typeof options.talkGroup !== 'string' || options.talkGroup.length > 60 ||
        (options.talkGroup.trim() && !/^(?:group:)?\d{5,15}$/u.test(options.talkGroup.trim())))
      throw new Error('主动搭话目标群需要 group:群号 或群号');
  }
  try { options.multipliers = normalizeMultipliers(options.multipliers); }
  catch (error) { throw new Error('探针乘数无效：' + error.message); }
  return options;
}
export function allowedActions(candidates, state) {
  return state.minute >= 1410 || state.minute < 390 ? [] : candidates;
}
export const askInstruction = '按日程与精力选一项。仅回 JSON {"choice":"候选ID"}。休息可加 restPeriods。';
// 【选择规则】的额度引导（2026-12-05 追加）。实机倾向是反复 rest/wait，把经济行动的
// 每日额度攒着不用；这里给的是她自己判断的口径，不是打卡表：
//   · 额度当天能用就用，别攒着；
//   · 同一件事隔一阵再做或换着来；
//   · 有正收益的事能做就别拿 rest/wait 占位；
//   · 状态确实低（精力 <25 或心情 <30）先回血。
// 文案只有这一份：注入块模板用 {{额度引导}} 占位，由 core/probe-game.js 填进来。
export const choiceGuidance = '目标是长期维持高位，不是每轮都填满；不要为了追数值连续唠/连续自拍。'
  + '社交有每日次数和精力成本，状态不错时优先做自己的事、休息、创作或等待；'
  + '状态确实低（精力<25 或心情<30）或有窗口快过时再社交，同一类互动隔一阵再做。';
const chars = text => [...text].length;
const cut = (text, n) => [...text].slice(0,n).join('');
export function askText(options, candidates, state) {
  const actions = candidates.map(a => a.id + '=' + a.label).concat('rest=继续休息').join('、');
  const menu = '能做什么 ' + actions + '。休息周期 ' + options.restPeriods.join('/');
  if (chars(menu) > options.caps.actions) throw new Error('候选块预算不足');
  const lines = [menu];
  let remaining = options.maxChars - chars(askInstruction) - chars(menu) - 1;
  if (remaining < 1) throw new Error('总预算不足以容纳候选');
  for (const [key, label] of [['schedule','此刻'],['mood','状态'],['previous','上一轮'],['recent','近日'],['identity','身份']]) {
    const n = Math.min(options.caps[key], remaining - 1);
    if (!state[key] || n <= chars(label) + 1) continue;
    const line = cut(label + ' ' + state[key], n);
    lines.push(line); remaining -= chars(line) + 1;
  }
  return lines.join('\n');
}
export function readChoice(text, candidates, options) {
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (value.choice === 'rest' && keys.every(k => k === 'choice' || k === 'restPeriods') &&
      options.restPeriods.includes(value.restPeriods ?? 1)) return { id:'rest', periods:value.restPeriods ?? 1 };
  return keys.length === 1 && candidates.some(a => a.id === value.choice) ? {id:value.choice, periods:1} : null;
}
// The idle decision is an injected system block in the bound session, not a
// separate request. Its wording therefore names the candidates and the exact
// reply shape; the surrounding conversation already carries identity/history.
export const probeHeading = '【空闲选择】';
// A tiny dependency-free hash picks one wording per state band per round. The
// seed is the round timestamp, so two probes minutes apart do not repeat the
// same sentence while a replay of one round stays reproducible.
function hashText(value) {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
const choose = (list, seed) => list[hashText(seed) % list.length];
// Each band carries three interchangeable phrasings. The numbers stay in the
// line so the log can still be matched against the computed life state.
const ENERGY_VOICES = [
  { max:25, ways:['快没电了，只想窝着不动，别安排事','整个人发虚，想瘫一会儿，不想费脑子','困得厉害，什么都懒得做，适合发呆'] },
  { max:46, ways:['有点蔫，不太想说话，适合发呆或休息','提不起劲，话少一点，慢慢来就行','累是累，还能应两句，别聊太久'] },
  { max:70, ways:['还行，能聊两句','状态一般，聊得动，但不主动起话头','不算累，正常聊就好'] },
  { max:101, ways:['精神不错，想找点事做','挺有劲，愿意搭话，也坐得住','状态很好，做什么都有兴致'] },
];
const MOOD_VOICES = {
  low: ['心里闷，想找人说话','情绪有点低，盼着有人来搭两句','心里堵着一小块，说出来会好受点'],
  mid: ['心情平稳','没什么起伏，平平的','不冷不热，挺平静'],
  high: ['心情不错','心情挺好，愿意多说两句','心里亮堂，聊什么都行'],
};
export function identityText(options) {
  if (!options || options.identityEnabled === false || options.identity === false) return '';
  const text = typeof options.identity === 'string' ? options.identity.replace(/[。.!！?？\s]+$/u, '').trim() : '';
  if (!text) return '';
  return cut('你是' + text + '。用你自己的口气判断，不要当客服。', 120);
}
export function statusText(state = {}, seed = Date.now()) {
  const energy = Number.isFinite(state.energy) ? Math.max(0, Math.min(100, state.energy)) : null;
  const mood = Number.isFinite(state.moodValence) ? state.moodValence : null;
  if (energy === null && mood === null) return '';
  const words = [];
  const facts = [];
  if (energy !== null) {
    const pct = Math.round(energy);
    const band = ENERGY_VOICES.find(row => pct < row.max);
    words.push(choose(band.ways, seed + ':energy'));
    facts.push('精力 ' + pct + '/100');
  }
  if (mood !== null) {
    const band = mood < -0.2 ? MOOD_VOICES.low : mood > 0.3 ? MOOD_VOICES.high : MOOD_VOICES.mid;
    words.push(choose(band, seed + ':mood'));
    facts.push('心情 ' + mood.toFixed(2));
  }
  return words.join('；') + '（' + facts.join('，') + '）';
}
export function silenceText(state = {}) {
  const now = Number.isFinite(state.now) ? state.now : Date.now();
  const last = state.lastMessageAt;
  if (!Number.isFinite(last) || last <= 0 || last > now) return '';
  const minutes = Math.floor((now - last) / 60000);
  return '已有 ' + minutes + ' 分钟没有真人消息' + (minutes >= 120 ? '，很久没人找你了' : '');
}
// Nicknames, QQ numbers and CQ-ish brackets never reach the block; the caller
// may pass raw snapshot rows and the policy keeps only the sentence itself.
const sanitize = text => String(text ?? '')
  .replace(/@\S+/gu, ' ')
  .replace(/\[[^\]\n]{0,24}\]/gu, ' ')
  .replace(/(?<!\d)\d{5,12}(?!\d)/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim();
function privateLines(rows) {
  const lines = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.text !== 'string') continue;
    const self = row.self === true || row.isSelf === true || row.role === 'self';
    const owner = row.owner === true || row.isOwner === true || row.role === 'owner';
    if (!self && !owner) continue;
    const text = cut(sanitize(row.text), 40);
    if (text) lines.push((self ? '我：' : '主人：') + text);
  }
  return lines.slice(-3);
}
function groupLines(rows) {
  const lines = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const self = row?.self === true || row?.isSelf === true || row?.role === 'self';
    if (self) continue;
    const text = cut(sanitize(typeof row === 'string' ? row : row?.text), 23);
    if (!text) continue;
    const ask = /[?？]$/u.test(text) || /(吗|呢|几点|什么|怎么|哪|谁|多少)$/u.test(text);
    lines.push((ask ? '有人问「' : '群里在聊「') + text + '」');
  }
  return lines.slice(-5);
}
export function probeBlock(options, candidates, state = {}) {
  const menu = candidates.map(a => a.id + '（' + a.label + '）').join('、') + '、rest（继续休息）';
  if (chars(menu) > options.caps.actions) throw new Error('候选块预算不足');
  const head = probeHeading + '现在是空闲时段，没有新的真人消息。结合上面的对话和此刻的状态，从候选中选一项。\n候选：' + menu;
  const tail = '\n只输出 JSON：{"choice":"候选ID"}。选休息可加 restPeriods（' + options.restPeriods.join('/') +
    '），如 {"choice":"rest","restPeriods":2}。';
  let remaining = options.maxChars - chars(head) - chars(tail);
  if (remaining < 1) throw new Error('总预算不足以容纳候选');
  const now = Number.isFinite(state.now) ? state.now : Date.now();
  const core = [];
  const addLine = (label, value, cap) => {
    if (typeof value !== 'string' || !value) return;
    const n = Math.min(cap, remaining - 1);
    if (n <= chars(label) + 1) return;
    const line = cut(label + ' ' + value, n);
    core.push(line); remaining -= chars(line) + 1;
  };
  addLine('此刻', state.schedule, options.caps.schedule);
  // Human wording wins whenever the host supplied the numeric state; the old
  // mood sentence stays as the fallback for callers that only send text.
  addLine('状态', statusText(state, now) || state.mood, options.caps.mood);
  // 数值经济：今日剩余额度、每项 delta、本时衰减、交流 CD。state.economy 由 host/probe.js
  // 传入快照；没传就完全不出现这一行（旧调用不变）。economyLine 自带「经济 」前缀，
  // 这里整行放入，不再走 addLine 的标签拼接（否则会变成「经济 经济 …」）。
  const economy = state.economy ? economyLine(state.economy) : '';
  if (economy) {
    const n = Math.min(options.caps.economy ?? 200, remaining - 1);
    if (n > 2) {
      const line = cut(economy, n);
      core.push(line); remaining -= chars(line) + 1;
    }
  }
  const silence = silenceText({ ...state, now });
  if (silence && chars(silence) <= options.caps.silence && chars(silence) + 1 <= remaining) {
    core.push(silence); remaining -= chars(silence) + 1;
  }
  addLine('上一轮', state.previous, options.caps.previous);
  addLine('待处理', state.pendingItems, 90);
  addLine('近期日记（资料）', state.recent, options.caps.recent);
  // Allocation order doubles as the truncation order: the identity line is
  // claimed after 此刻/状态/上一轮 but before the two chat snapshots, and the
  // snapshots only land when their whole block fits (no half blocks).
  const identity = cut(identityText(options), options.caps.identity);
  let identityLine = '';
  if (identity && chars(identity) + 1 <= remaining) {
    identityLine = identity; remaining -= chars(identity) + 1;
  }
  const addBlock = (title, lines, cap) => {
    if (!lines.length || cap <= chars(title)) return '';
    const text = cut([title, ...lines].join('\n'), cap);
    if (chars(text) + 1 > remaining) return '';
    remaining -= chars(text) + 1;
    return text;
  };
  const privateBlock = addBlock('【最近私聊】', privateLines(state.privateMessages), options.caps.private);
  const groupBlock = addBlock('【群里在说】', groupLines(state.groupMessages), options.caps.group);
  const lines = [];
  if (identityLine) lines.push(identityLine);
  lines.push(...core);
  if (privateBlock) lines.push(privateBlock);
  if (groupBlock) lines.push(groupBlock);
  return head + (lines.length ? '\n' + lines.join('\n') : '') + tail;
}
// Models sometimes wrap JSON in a fence or one sentence. Locate the reply
// object first, then keep readChoice as the single authority on its meaning.
export function parseProbeReply(text, candidates, options) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/iu);
  const raw = (fenced ? fenced[1] : text).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return readChoice(raw.slice(start, end + 1), candidates, options);
}
