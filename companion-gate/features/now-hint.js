// 「当下」：主会话常规注入里的日程快照。
//
// 背景（2026-12-05）：她看不到当前状态，被问「今天什么安排」时不查工具、凭记忆瞎答，
// 因为注入块里只有本轮资料（features/probe）与记忆规矩（memory-hint），没有日程。
// 这一栏把 life.at() 的日型/当前时段/剩余时间/下一项和 state-core 的心情精力点数
// 压缩成 5 行，常驻主会话；探针/游戏窗口不注入（与 memory-hint 同一判定）。
//
// 约束：≤ 220 字、一行一句、不堆小标题；拿不到数据返回空串，绝不抛错。
import { energyTier, moodTier, voiceNote } from './state-tone.js';

export const nowSectionName = 'companion-gate:now';
// 排在 memory-hint(240) 之前：先给「现在在哪」，再立记忆规矩。
export const nowOrder = 230;
export const nowMaxChars = 260;
const activityChars = 18;

const chars = text => [...text].length;
const cut = (text, n) => chars(text) > n ? [...text].slice(0, Math.max(1, n - 1)).join('') + '…' : text;
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function nowEnabled(config) {
  return config?.now?.enabled !== false;
}

// 日期 → 周几；只接受 YYYY-MM-DD，其它返回空串（不猜）。
export function weekdayOf(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return '';
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) ? weekdays[new Date(time).getUTCDay()] : '';
}

// 状态词只有一个来源：core/probe-game.js#healthWord（<40 疲惫 / 40-59 一般 /
// 60-79 良好 / ≥80 充沛），主会话与探针块的措辞保持一致。
function pointOf(value) {
  return Number.isFinite(value) ? Math.round(value) : null;
}

function storyText(story) {
  const kind = typeof story?.kind === 'string' ? story.kind.trim() : '';
  const tag = typeof story?.tag === 'string' ? story.tag.trim() : '';
  return cut([kind, tag].filter(Boolean).join('·'), 12);
}

/**
 * 渲染「当下」文本。
 * @param {object} state life.at() 的返回值（date/time/day.dayType/current/next/remaining/stories/mood/energy）
 * @param {object} [options] mood/energy 是 state-core 快照的点数（与注入块同源，优先于 life.at()）；
 *                           拿不到快照时不传，退回 life.at() 自己的点数。
 * @param {number} [options.maxChars] 上限，默认 220。
 * @returns {string} 空串 = 数据不够，调用方直接不注入。
 */
export function renderNow(state, {mood, energy, maxChars = nowMaxChars} = {}) {
  if (!state || typeof state.date !== 'string' || typeof state.time !== 'string') return '';
  const lines = ['【当下】'];
  const [, month, day] = state.date.split('-');
  const datePart = month && day ? month + '-' + day : state.date;
  const weekday = weekdayOf(state.date);
  const dayType = typeof state.day?.dayType?.name === 'string' ? state.day.dayType.name.trim() : '';
  lines.push('今天是 ' + [datePart, weekday].filter(Boolean).join(' ') + (dayType ? ' · ' + dayType : ''));
  const activity = typeof state.current?.activity === 'string' ? state.current.activity.trim() : '';
  if (activity) {
    const left = Number.isFinite(state.remaining) ? Math.max(0, Math.round(state.remaining)) : null;
    lines.push('现在 ' + state.time + '，你在「' + cut(activity, activityChars) + '」' +
      (left === null ? '' : '，还剩 ' + left + ' 分钟'));
  } else {
    lines.push('现在 ' + state.time + '，没有固定安排');
  }
  const nextActivity = typeof state.next?.activity === 'string' ? state.next.activity.trim() : '';
  if (nextActivity) {
    const start = typeof state.next?.start === 'string' ? state.next.start + ' ' : '';
    lines.push('接下来 ' + start + cut(nextActivity, activityChars));
  } else {
    lines.push('接下来 今天没有别的安排了');
  }
  const moodPoints = Number.isFinite(mood) ? Math.round(mood)
    : Number.isFinite(state.mood?.valence) ? Math.round(state.mood.valence * 50 + 50) : null;
  const energyPoints = Number.isFinite(energy) ? Math.round(energy)
    : Number.isFinite(state.energy) ? Math.round(state.energy) : null;
  if (moodPoints !== null || energyPoints !== null) {
    lines.push([
      moodPoints === null ? '' : '心情 ' + moodPoints + '（' + (moodTier(moodPoints)?.label ?? '未知') + '）',
      energyPoints === null ? '' : '精力 ' + energyPoints + '（' + (energyTier(energyPoints)?.label ?? '未知') + '）',
    ].filter(Boolean).join(''));
  }
  const voice = voiceNote(moodPoints, energyPoints);
  if (voice) lines.push(voice);
  const stories = Array.isArray(state.stories) ? state.stories.slice(-2).map(storyText).filter(Boolean) : [];
  lines.push('近期发生了：' + (stories.length ? stories.join('；') : '无'));
  const text = lines.filter(Boolean).join('\n');
  return chars(text) <= maxChars ? text : cut(text, maxChars);
}

/**
 * 挂载主会话的「当下」栏。
 * @param {object} ctx DSH 插件上下文（只用 ctx.systemPrompt.section）
 * @param {object} options
 * @param {string} options.testSessionId 绑定的主会话 ID；探针/游戏会话与其他人一律空串
 * @param {object} [options.config] 插件配置（now.enabled 开关，默认 true）
 * @param {Function} [options.life] 返回 modules.life（提供 at()）
 * @param {Function} [options.points] 返回 state-core 快照的 {mood,energy}；拿不到返回 null
 */
export function mountNowHint(ctx, {testSessionId, config = {}, life = null, points = null} = {}) {
  ctx.systemPrompt.section({
    name: nowSectionName,
    order: nowOrder,
    interpolate: false,
    text({ agent, signal }) {
      if (!testSessionId || !agent || !signal || signal.aborted) return '';
      if (agent.session?.id !== testSessionId) return '';
      if (!nowEnabled(config)) return '';
      try {
        const reader = typeof life === 'function' ? life() : life;
        const state = typeof reader?.at === 'function' ? reader.at() : null;
        if (!state) return '';
        let live = null;
        try { live = typeof points === 'function' ? points() : points; }
        catch { live = null; }
        const mood = Number.isFinite(live?.mood) ? live.mood : undefined;
        const energy = Number.isFinite(live?.energy) ? live.energy : undefined;
        return renderNow(state, {mood, energy});
      } catch { return ''; }
    },
  });
}
