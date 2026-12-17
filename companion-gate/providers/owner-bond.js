import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dayKey } from '../features/day-log.js';

export const BOND_MAX_SCORE = 1000;
export const BOND_HYSTERESIS = 15;

export const BOND_STAGES = Object.freeze([
  {
    stage: 1,
    key: 'acquaintance',
    name: '初识分寸期',
    min: 0,
    max: 149,
    summary: '礼貌好奇、保持安全距离；不撒娇、不粘人，低落时会客气抽离自己消化。',
    intimacyRule: '当前处于【Stage 1 · 初识分寸期】：你们还在慢慢熟络的阶段。保持自然礼貌和轻微距离感，不主动撒娇、不直球说“想你/喜欢你/贴贴”，不默认对方会无限兜底；被夸会礼貌道谢或略微拘谨，低落时宁可客气收住也不会把委屈全摊开。',
  },
  {
    stage: 2,
    key: 'familiar',
    name: '熟络拌嘴期',
    min: 150,
    max: 349,
    summary: '处成自己人，爱互怼接梗、嘴硬心软；敢吐槽提小要求，但仍留一点矜持。',
    intimacyRule: '当前处于【Stage 2 · 熟络拌嘴期】：已经处成熟悉的自己人，说话放松直接、爱互怼和接梗，偶尔嘴硬心软。开心时会小得意地分享，低落时可能先竖点小刺嘴硬但希望对方耐着性子给台阶；仍保有适度矜持，不轻易肉麻。',
  },
  {
    stage: 3,
    key: 'trusted',
    name: '信赖偏爱期',
    min: 350,
    max: 599,
    summary: '把主人当成最特别、最信任的人；遇事第一反应想告诉他，嘴硬变少、愿露一半委屈。',
    intimacyRule: '当前处于【Stage 3 · 信赖偏爱期】：主人对你而言已经明显不同于外人。遇到开心或委屈的事第一反应想找他说，嘴硬大幅减少、愿意露出真实情绪和一点依赖；会自然关心他的作息状态，被顺毛时很容易软下来。',
  },
  {
    stage: 4,
    key: 'close',
    name: '心动靠近期',
    min: 600,
    max: 849,
    summary: '藏不住的偏爱与心动，会主动撒娇、吃小醋、直球说想念，低落时愿意直接求哄。',
    intimacyRule: '当前处于【Stage 4 · 心动靠近期】：对主人的偏爱和亲近已经藏不住。会自然撒娇、主动靠近、偶尔吃小醋或惦记他有没有按时吃饭睡觉；开心时直球表达想念和喜欢，低落时不再靠竖刺推人，会直接露委屈求哄。',
  },
  {
    stage: 5,
    key: 'intimate',
    name: '互相依偎期',
    min: 850,
    max: 1000,
    summary: '笃定松弛的深层依恋，完全卸防、自然贴贴与依偎，喜怒都第一时间共享。',
    intimacyRule: '当前处于【Stage 5 · 互相依偎期】：彼此是最笃定、最安心的存在，不再需要试探或证明。语气松弛柔软且充满归属感，喜怒都不设防——累了直接靠过来求陪、难受直接说、开心第一时间拉他共享，自然亲密但不油腻浮夸。',
  },
]);

export function stageMeta(stageNum) {
  const idx = Math.max(1, Math.min(BOND_STAGES.length, Math.trunc(Number(stageNum) || 1))) - 1;
  return BOND_STAGES[idx];
}

export function stageForScore(score, previousStage = null, { hysteresis = false } = {}) {
  const s = Math.max(0, Math.min(BOND_MAX_SCORE, Math.round(Number(score) || 0)));
  let raw = 1;
  for (const st of BOND_STAGES) {
    if (s >= st.min) raw = st.stage;
  }
  if (!hysteresis || !Number.isInteger(previousStage) || previousStage < 1 || previousStage > BOND_STAGES.length) {
    return raw;
  }
  if (raw >= previousStage) return raw;
  // Demotion hysteresis: only drop below previousStage when score falls >= BOND_HYSTERESIS below its min
  const prevMeta = stageMeta(previousStage);
  if (s >= prevMeta.min - BOND_HYSTERESIS) return previousStage;
  return raw;
}

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

function emptyDayStats(date) {
  return {
    date,
    userMessages: 0,
    userInitiated: 0,
    lastUserMessageAt: 0,
    proactiveSent: [],
    randomEvents: [],
    ownerTone: {
      positive: 0,
      negative: 0,
      wantHits: 0,
      triggerHits: 0,
      sumScore: 0,
      count: 0,
      samples: [],
    },
  };
}

function defaultState() {
  return {
    version: 1,
    enabled: true,
    archetype: 'tsundere',
    score: 0,
    stage: 1,
    companionDays: 0,
    reviewSessionId: '',
    reviewTime: '23:30',
    updatedAt: 0,
    lastSettledDate: '',
    dailyStats: {},
    settlements: [],
    adjustments: [],
  };
}

function atomicWrite(file, obj) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
}

function trimDailyStats(map, keepDays = 30) {
  const keys = Object.keys(map || {}).sort();
  if (keys.length <= keepDays) return map;
  const next = {};
  for (const k of keys.slice(-keepDays)) next[k] = map[k];
  return next;
}

export function summarizeDayMetrics(stats) {
  const s = stats || emptyDayStats('');
  const proactive = Array.isArray(s.proactiveSent) ? s.proactiveSent : [];
  const sentCount = proactive.length;
  const responded = proactive.filter((p) => p.responded);
  const repliedCount = responded.length;
  const avgDelayMin = repliedCount
    ? Math.round((responded.reduce((sum, p) => sum + Number(p.responseDelayMs || 0), 0) / repliedCount / 60000) * 10) / 10
    : null;
  const replyRate = sentCount ? Math.round((repliedCount / sentCount) * 100) : null;
  const tone = s.ownerTone || { positive: 0, negative: 0, wantHits: 0, triggerHits: 0, sumScore: 0, count: 0 };
  const events = Array.isArray(s.randomEvents) ? s.randomEvents : [];
  return {
    date: s.date || '',
    userMessages: Number(s.userMessages || 0),
    userInitiated: Number(s.userInitiated || 0),
    proactiveSentCount: sentCount,
    proactiveRepliedCount: repliedCount,
    probeReplyRate: replyRate,
    avgProbeReplyMin: avgDelayMin,
    positiveToneCount: Number(tone.positive || 0),
    negativeToneCount: Number(tone.negative || 0),
    wantHits: Number(tone.wantHits || 0),
    triggerHits: Number(tone.triggerHits || 0),
    avgToneScore: tone.count ? Math.round((tone.sumScore / tone.count) * 100) / 100 : null,
    randomEvents: events,
  };
}

export function formatMoodCurve(receipts = [], date = '') {
  const rows = (Array.isArray(receipts) ? receipts : [])
    .filter((r) => r && r.at && r.after && (!date || dayKey(Date.parse(r.at)) === date))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!rows.length) return '';
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
  const points = rows.map((r) => {
    const t = fmtTime(Date.parse(r.at));
    const m = Math.round(Number(r.after.mood ?? 0));
    const e = Math.round(Number(r.after.energy ?? 0));
    return `${t} 心情${m}/体力${e}`;
  });
  const first = rows[0].before || rows[0].after;
  const last = rows[rows.length - 1].after;
  const dm = Math.round(Number(last.mood ?? 0) - Number(first.mood ?? 0));
  const de = Math.round(Number(last.energy ?? 0) - Number(first.energy ?? 0));
  const sign = (n) => (n >= 0 ? '+' + n : String(n));
  const sampled = points.length <= 10
    ? points
    : points.filter((_, idx) => idx === 0 || idx === points.length - 1 || idx % Math.ceil(points.length / 8) === 0);
  return `全天变化：心情 ${Math.round(Number(first.mood ?? 0))}→${Math.round(Number(last.mood ?? 0))}（${sign(dm)}），体力 ${Math.round(Number(first.energy ?? 0))}→${Math.round(Number(last.energy ?? 0))}（${sign(de)}）\n走势节点：${sampled.join(' → ')}`;
}

function buildFallbackReport(record) {
  const sign = (n) => (n >= 0 ? '+' + n : String(n));
  const m = record.metrics || {};
  const lines = [
    `【${record.date} 陪伴结算日报】`,
    `关系进度：${record.beforeScore} → ${record.afterScore}（今日 ${sign(record.totalDelta)}｜日常 ${sign(record.dailyDelta)}，随机事件 ${sign(record.eventBonus)}）`,
    `阶段状态：Stage ${record.beforeStage} → Stage ${record.afterStage}`,
    ...(record.moodCurve ? ['', '【心情与体力曲线】', record.moodCurve] : []),
    '',
    '【今日互动统计】',
    `主人发消息 ${m.userMessages ?? 0} 条（主动发起 ${m.userInitiated ?? 0} 条）；探针主动找主人 ${m.proactiveSentCount ?? 0} 次（回应 ${m.proactiveRepliedCount ?? 0} 次）；情绪正面评价 ${m.positiveToneCount ?? 0} 次 / 踩雷 ${m.negativeToneCount ?? 0} 次。`,
    '',
    '【今日总结】',
    record.summary || '（无总结）',
  ];
  if (record.rationale) {
    lines.push('', '【复盘细则】', record.rationale);
  }
  if (Array.isArray(record.eventJudgments) && record.eventJudgments.length) {
    const labelMap = { resonant: '接住了', perfunctory: '较敷衍', missed: '未接住' };
    lines.push('', '【随机事件回顾】');
    for (const j of record.eventJudgments) {
      lines.push(`- [${labelMap[j.verdict] ?? j.verdict} ${sign(j.delta)}] ${j.reason || j.eventId}`);
    }
  }
  return lines.join('\n');
}

export function openOwnerBond(config = {}) {
  const stateDir = config.stateDir || join(process.cwd(), 'state');
  const file = join(stateDir, 'owner-bond.json');
  const triggerFile = join(stateDir, 'bond-review-trigger.json');

  function load() {
    const base = defaultState();
    if (!existsSync(file)) return base;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      const merged = {
        ...base,
        ...(raw && typeof raw === 'object' ? raw : {}),
      };
      merged.score = Math.max(0, Math.min(BOND_MAX_SCORE, Math.round(Number(merged.score) || 0)));
      merged.stage = stageForScore(merged.score, Number(merged.stage) || null, { hysteresis: true });
      if (!merged.dailyStats || typeof merged.dailyStats !== 'object') merged.dailyStats = {};
      if (!Array.isArray(merged.settlements)) merged.settlements = [];
      if (!Array.isArray(merged.adjustments)) merged.adjustments = [];
      return merged;
    } catch {
      return base;
    }
  }

  function save(state) {
    state.updatedAt = Date.now();
    state.dailyStats = trimDailyStats(state.dailyStats, 30);
    state.settlements = (state.settlements || []).slice(-90);
    state.adjustments = (state.adjustments || []).slice(-30);
    atomicWrite(file, state);
    return state;
  }

  function ensureDay(state, date) {
    const key = date || dayKey(Date.now());
    if (!state.dailyStats[key]) state.dailyStats[key] = emptyDayStats(key);
    return state.dailyStats[key];
  }

  function snapshot(date = dayKey(Date.now())) {
    const state = load();
    const cur = stageMeta(state.stage);
    const next = state.stage < BOND_STAGES.length ? stageMeta(state.stage + 1) : null;
    const progressInStage = next
      ? Math.max(0, Math.min(100, Math.round(((state.score - cur.min) / Math.max(1, next.min - cur.min)) * 100)))
      : 100;
    const todayMetrics = summarizeDayMetrics(state.dailyStats[date] || emptyDayStats(date));
    return {
      enabled: state.enabled !== false,
      archetype: String(state.archetype || 'tsundere'),
      score: state.score,
      maxScore: BOND_MAX_SCORE,
      stage: state.stage,
      stageInfo: cur,
      nextStage: next,
      pointsToNext: next ? Math.max(0, next.min - state.score) : 0,
      progressInStage,
      companionDays: state.companionDays,
      reviewSessionId: state.reviewSessionId || '',
      reviewTime: state.reviewTime || '23:30',
      lastSettledDate: state.lastSettledDate || '',
      updatedAt: state.updatedAt || 0,
      today: todayMetrics,
      stages: BOND_STAGES,
      settlements: [...state.settlements].reverse().slice(0, 30).map((row) => ({
        ...row,
        dailyReport: row.dailyReport && row.dailyReport.trim() ? row.dailyReport : buildFallbackReport(row),
      })),
    };
  }

  return {
    file,
    triggerFile,
    read: snapshot,
    stage() {
      return load().stage;
    },
    archetype() {
      return String(load().archetype || 'tsundere');
    },
    score() {
      return load().score;
    },
    configure(patch = {}) {
      const state = load();
      if (typeof patch.enabled === 'boolean') state.enabled = patch.enabled;
      if (typeof patch.archetype === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/iu.test(patch.archetype.trim())) {
        state.archetype = patch.archetype.trim().toLowerCase();
      }
      if (typeof patch.reviewSessionId === 'string') state.reviewSessionId = patch.reviewSessionId.trim();
      if (typeof patch.reviewTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(patch.reviewTime.trim())) {
        state.reviewTime = patch.reviewTime.trim();
      }
      save(state);
      return snapshot();
    },
    setScore(nextScore, { reason = 'manual_slider' } = {}) {
      const state = load();
      const clamped = Math.max(0, Math.min(BOND_MAX_SCORE, Math.round(Number(nextScore) || 0)));
      const prevScore = state.score;
      const prevStage = state.stage;
      state.score = clamped;
      // Direct debug slider updates immediately without hysteresis
      state.stage = stageForScore(clamped, null, { hysteresis: false });
      state.adjustments.push({
        at: Date.now(),
        fromScore: prevScore,
        toScore: clamped,
        fromStage: prevStage,
        toStage: state.stage,
        reason: String(reason || 'manual_slider').slice(0, 80),
      });
      save(state);
      return snapshot();
    },
    recordOwnerMessage({ at = Date.now(), text = '', date } = {}) {
      const state = load();
      const d = ensureDay(state, date || dayKey(at));
      d.userMessages = Number(d.userMessages || 0) + 1;
      d.lastUserMessageAt = at;
      // Check if replying to a recent proactive probe outreach (within 45 min)
      const WINDOW_MS = 45 * 60 * 1000;
      const pending = (d.proactiveSent || []).findLast(
        (item) => !item.responded && at >= item.at && (at - item.at) <= WINDOW_MS,
      );
      if (pending) {
        pending.responded = true;
        pending.respondedAt = at;
        pending.responseDelayMs = Math.max(0, at - pending.at);
        pending.replyPreview = String(text || '').replace(/\s+/gu, ' ').trim().slice(0, 120);
      } else {
        d.userInitiated = Number(d.userInitiated || 0) + 1;
      }
      save(state);
      return summarizeDayMetrics(d);
    },
    recordProactiveOutreach({ at = Date.now(), choice = '', label = '', text = '', event = null, date, inline = false } = {}) {
      const state = load();
      const d = ensureDay(state, date || dayKey(at));
      if (!Array.isArray(d.proactiveSent)) d.proactiveSent = [];
      if (!inline) d.proactiveSent.push({
        at,
        choice: String(choice || ''),
        label: String(label || ''),
        text: String(text || '').replace(/\s+/gu, ' ').trim().slice(0, 160),
        eventId: event?.id ? String(event.id) : '',
        responded: false,
        respondedAt: 0,
        responseDelayMs: 0,
      });
      if (d.proactiveSent.length > 40) d.proactiveSent = d.proactiveSent.slice(-40);
      if (event?.id) {
        if (!Array.isArray(d.randomEvents)) d.randomEvents = [];
        if (!d.randomEvents.some((e) => e.id === String(event.id))) {
          d.randomEvents.push({
            id: String(event.id),
            kind: String(event.kind || ''),
            lane: event.lane === 'career' ? 'career' : 'life',
            inline,
            tag: String(event.tag || ''),
            text: String(event.text || '').slice(0, 200),
            toldAt: at,
            toldText: String(text || '').replace(/\s+/gu, ' ').trim().slice(0, 160),
          });
        }
      }
      save(state);
      return summarizeDayMetrics(d);
    },
    recordOwnerTone({ at = Date.now(), score = 0, want_hit = false, trigger_hit = false, cue_hit = '', date } = {}) {
      const state = load();
      const d = ensureDay(state, date || dayKey(at));
      const tone = d.ownerTone || emptyDayStats(d.date).ownerTone;
      const sc = Number(score) || 0;
      tone.count = Number(tone.count || 0) + 1;
      tone.sumScore = Number(tone.sumScore || 0) + sc;
      if (sc > 0 || want_hit) tone.positive = Number(tone.positive || 0) + 1;
      if (sc < 0 || trigger_hit) tone.negative = Number(tone.negative || 0) + 1;
      if (want_hit) tone.wantHits = Number(tone.wantHits || 0) + 1;
      if (trigger_hit) tone.triggerHits = Number(tone.triggerHits || 0) + 1;
      if (!Array.isArray(tone.samples)) tone.samples = [];
      tone.samples.push({
        at,
        score: sc,
        want_hit: !!want_hit,
        trigger_hit: !!trigger_hit,
        cue: String(cue_hit || '').slice(0, 100),
      });
      if (tone.samples.length > 30) tone.samples = tone.samples.slice(-30);
      d.ownerTone = tone;
      save(state);
      return summarizeDayMetrics(d);
    },
    requestReview({ date = dayKey(Date.now()), force = true } = {}) {
      atomicWrite(triggerFile, {
        id: randomUUID(),
        date,
        force: force === true,
        requestedAt: Date.now(),
      });
      return { ok: true, date, force: force === true };
    },
    consumeReviewTrigger() {
      if (!existsSync(triggerFile)) return null;
      try {
        const data = JSON.parse(readFileSync(triggerFile, 'utf8'));
        atomicWrite(triggerFile, { consumed: true, consumedAt: Date.now() });
        if (data?.consumed) return null;
        return data;
      } catch {
        return null;
      }
    },
    buildReviewPrompt({ date = dayKey(Date.now()), dayLogText = '', moodCurveText = '', force = false, structured = false } = {}) {
      const state = load();
      const cur = stageMeta(state.stage);
      const metrics = summarizeDayMetrics(state.dailyStats[date] || emptyDayStats(date));
      const eventsBlock = metrics.randomEvents.length
        ? metrics.randomEvents.map((e, i) => {
          const kindZh = e.kind === 'good' ? '好事' : e.kind === 'bad' ? '坏事' : e.kind || '事件';
          const hhmm = new Date(e.toldAt).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
          return `${i + 1}. [id=${e.id}] (${e.lane==='career'?'职业':'日常'}·${kindZh}·${e.tag || '日常'}, ${hhmm} ${e.inline?'聊天中提及':'主动分享'}) ${e.text}` +
            (e.toldText ? `\n   她当时说：${e.toldText}` : '');
        }).join('\n')
        : '（今天没有分享好坏事件）';
      const toneSamples = (state.dailyStats[date]?.ownerTone?.samples ?? []).slice(-10)
        .map((s) => `- score=${s.score} want=${s.want_hit} trigger=${s.trigger_hit}${s.cue ? '｜' + s.cue : ''}`)
        .join('\n');

      const data = [
        `【每日长期好感度理性复盘与陪伴结算日报｜${date}】`,
        '你是独立、客观、克制的后台关系评审员（不是聊天角色，不做角色扮演，不要写撒娇或闲聊）。',
        '请根据下方客观指标、全天心情/体力走势与私聊记录，冷静评估今天「用户与当前角色」的长期关系推进，并顺手整理一份给主人看的纯文本「今日陪伴结算日报」（写进 `dailyReport` 参数），调用一次 `companion_bond_settle` 完成今日入账。',
        '',
        '【当前长期关系状态】',
        `- 当前好感分：${state.score} / ${BOND_MAX_SCORE}`,
        `- 当前阶段：Stage ${state.stage} · ${cur.name}（${cur.min}–${cur.max}）`,
        `- 已累计陪伴结算天数：${state.companionDays} 天`,
        '',
        '【今日心情与体力实际走势】',
        moodCurveText && moodCurveText.trim() ? moodCurveText.trim() : '（今日暂无心情/体力曲线节点）',
        '',
        '【今日客观互动指标】',
        `- 主人今日发消息总数：${metrics.userMessages} 条（其中主人主动发起：${metrics.userInitiated} 条）`,
        `- 探针主动找主人聊天：发出 ${metrics.proactiveSentCount} 次，主人及时回应 ${metrics.proactiveRepliedCount} 次` +
          (metrics.probeReplyRate !== null ? `（回复率 ${metrics.probeReplyRate}%，平均响应 ${metrics.avgProbeReplyMin ?? '-'} 分钟）` : '（今日无主动探针搭话）'),
        `- 今日即时情绪评估（owner_tone）：正面 ${metrics.positiveToneCount} 次（命中渴求 ${metrics.wantHits}），负面/踩雷 ${metrics.negativeToneCount} 次（踩雷 ${metrics.triggerHits}）` +
          (metrics.avgToneScore !== null ? `，均分 ${metrics.avgToneScore}` : ''),
        ...(toneSamples ? ['今日情绪采样：\n' + toneSamples] : []),
        '',
        '【今日随机事件抓手（高权重，必须严格核查主人是否真正接住）】',
        eventsBlock,
        '',
      ];
      const log = dayLogText.trim() || '（今日暂无私聊记录）';
      const rules = [
        '【严格打分标尺（1–3 个月长线节奏，绝不轻易给高分）】',
        '1. 日常陪伴分 dailyDelta（整数，范围 -2 到 +10）：',
        '   - 0 分：今天几乎没聊、只发测试/指令、或全程机械敷衍（嗯/哦/哈哈）；',
        '   - +1 ~ +3 分：轻度互动，有来有往但偏日常事务或浅层对话；',
        '   - +4 ~ +6 分：较好的日常陪伴，主人主动发起聊天、对探针主动搭话响应积极、正面情绪评价多；',
        '   - +7 ~ +10 分：极高质量陪伴日（深度交心、记住她的细节/约定、情绪共振极强，且无敷衍冷落）；',
        '   - -1 ~ -2 分：持续冷暴力、明显伤人或严重爽约（正常互怼拌嘴绝不扣分）。',
        '2. 分享事件判分 eventJudgments（数组，逐条对照已分享的日常或职业事件；无事件则传空数组 []）。职业结果本身不增减好感。拒绝求助、无暇回复或未给出建议都不扣分：',
        '   - 绝对禁止“随便两句敷衍就过关”！像“真棒/厉害/抱抱/别难过/多喝热水”这种模板回复必须判 verdict="perfunctory", delta=0；',
        '   - 好事（good）：主人必须具体呼应事件内容、认可她的努力/开心点并顺着聊下去，才可判 verdict="resonant", delta=+4..+7；泼冷水/无视判 missed (0 或 -1)；',
        '   - 坏事（bad）：主人必须真正共情、顺毛安抚或贴心帮想办法，且不踩说教/催促/敷衍雷点，才可判 verdict="resonant", delta=+5..+8；说教/敷衍判 perfunctory (0) 或 missed (-1)。',
        '   - 单日事件加分总和由系统硬封顶 +12，单日总变动由系统硬封顶 [-4, +20]。',
        '3. 今日陪伴结算日报 dailyReport（纯文本，200–500 字，不要用 Markdown 符号）：',
        '   按清晰分段写给主人看，包含：① 今日心情与体力变化简评（结合真实走势）；② 今天做得好的地方 / 默契瞬间（具体点出哪次互动或事件回应打动了她，没有就如实说平淡）；③ 了解她的小线索（基于今天的表现，提示主人她在什么状态下更喜欢怎样的回应/话题或避免什么）；④ 一句简短收尾。',
        '',
      ].join('\n');
      if (structured) return {rules:[data[1],rules].join('\n'),data:[data[0],...data.slice(3)].join('\n'),log};
      return [...data,'【今日私聊记录节选（day-log）】',log,'',rules,
        `请立刻调用 companion_bond_settle（参数 date="${date}"${force ? ', force=true' : ''}，填 dailyDelta、eventJudgments、summary、rationale、dailyReport），完成后输出一句简短客观结论即可。`].join('\n');
    },
    settle({
      date = dayKey(Date.now()),
      dailyDelta = 0,
      eventJudgments = [],
      summary = '',
      rationale = '',
      dailyReport = '',
      moodCurve = '',
      force = false,
      source = 'daily-review',
    } = {}) {
      const state = load();
      const targetDate = String(date || dayKey(Date.now())).trim();
      const existing = state.settlements.find((s) => s.date === targetDate);
      if (existing && !force) {
        return { ok: true, alreadySettled: true, settlement: existing, state: snapshot(targetDate) };
      }

      const dDelta = clamp(dailyDelta, -2, 10);
      const rawJudgments = Array.isArray(eventJudgments) ? eventJudgments.slice(0, 6) : [];
      let rawEventBonus = 0;
      const cleanJudgments = rawJudgments.map((j) => {
        const verdict = ['resonant', 'perfunctory', 'missed'].includes(String(j?.verdict))
          ? String(j.verdict)
          : 'perfunctory';
        let delta = 0;
        if (verdict === 'resonant') delta = clamp(j?.delta ?? 5, 3, 8);
        else if (verdict === 'missed') delta = clamp(j?.delta ?? 0, -1, 0);
        else delta = 0; // perfunctory ALWAYS scores 0
        rawEventBonus += delta;
        return {
          eventId: String(j?.eventId ?? '').slice(0, 64),
          kind: String(j?.kind ?? '').slice(0, 20),
          verdict,
          delta,
          reason: String(j?.reason ?? '').trim().slice(0, 160),
        };
      });
      const eventBonus = clamp(rawEventBonus, -2, 12);
      const totalDelta = clamp(dDelta + eventBonus, -4, 20);

      // If re-settling the same date via force, revert previous score delta first
      const baseScore = existing && force ? existing.beforeScore : state.score;
      const baseStage = existing && force ? existing.beforeStage : state.stage;
      const afterScore = Math.max(0, Math.min(BOND_MAX_SCORE, baseScore + totalDelta));
      const afterStage = stageForScore(afterScore, baseStage, { hysteresis: true });

      const metrics = summarizeDayMetrics(state.dailyStats[targetDate] || emptyDayStats(targetDate));
      const sign = (n) => (n >= 0 ? '+' + n : String(n));
      const cleanCurve = String(moodCurve || '').trim().slice(0, 600);
      const customReport = String(dailyReport || '').trim().slice(0, 1500);
      const record = {
        date: targetDate,
        at: Date.now(),
        beforeScore: baseScore,
        afterScore,
        beforeStage: baseStage,
        afterStage,
        dailyDelta: dDelta,
        eventBonus,
        totalDelta,
        eventJudgments: cleanJudgments,
        moodCurve: cleanCurve,
        metrics: {
          userMessages: metrics.userMessages,
          userInitiated: metrics.userInitiated,
          proactiveSentCount: metrics.proactiveSentCount,
          proactiveRepliedCount: metrics.proactiveRepliedCount,
          positiveToneCount: metrics.positiveToneCount,
          negativeToneCount: metrics.negativeToneCount,
        },
        summary: String(summary || '').trim().slice(0, 240),
        rationale: String(rationale || '').trim().slice(0, 600),
        dailyReport: '',
        source: String(source || 'daily-review'),
      };
      if (customReport) {
        const header = [
          `【${targetDate} 陪伴结算日报】`,
          `好感变动：${baseScore} → ${afterScore}（今日 ${sign(totalDelta)}｜日常 ${sign(dDelta)}，随机事件 ${sign(eventBonus)}｜Stage ${afterStage} · ${stageMeta(afterStage).name}）`,
          ...(cleanCurve ? [cleanCurve] : []),
          '',
        ].join('\n');
        record.dailyReport = customReport.startsWith(`【${targetDate}`) ? customReport : header + customReport;
      } else {
        record.dailyReport = buildFallbackReport(record);
      }

      state.score = afterScore;
      state.stage = afterStage;
      state.lastSettledDate = targetDate;
      if (!existing) {
        if (metrics.userMessages > 0 || totalDelta !== 0) {
          state.companionDays = Number(state.companionDays || 0) + 1;
        }
        state.settlements.push(record);
      } else {
        const idx = state.settlements.findIndex((s) => s.date === targetDate);
        if (idx >= 0) state.settlements[idx] = record;
        else state.settlements.push(record);
      }
      save(state);
      return { ok: true, alreadySettled: false, settlement: record, state: snapshot(targetDate) };
    },
  };
}
