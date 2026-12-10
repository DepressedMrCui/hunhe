import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { surfcoreRoot as resolveSurfcoreRoot } from './release-paths.js';
import { createIdleProbe } from '../core/idle-probe.js';
import { probeOptions, probeBlock, parseProbeReply, allowedActions } from '../core/probe-policy.js';
import { readChatRows, sortChatRows } from './snapshot.js';
import { goalProbeAction, probeActionGrants, probeActionTools, probeActions, writableProbeActions }
  from '../features/probe-actions.js';
import { creationTool } from '../features/creation-tool.js';
import { calendarReadName, calendarWriteName } from '../features/calendar-tools.js';
import { memoryReadName, updateName } from '../features/state-tools.js';
import { toolAllowed } from '../features/tool-policy.js';
import { operationKey } from '../providers/state.js';
import { creationRequest, creativeCaption, deliveryNote, failureNote } from '../core/creation-run.js';
import { canRest, chooseGameAction, formatGameRound, gameOptions, gamePoints, gameTime, openProbeGame,
  statusLegendAnchor, statusValueAnchor } from '../core/probe-game.js';
import { probeHandbook } from '../core/probe-handbook.js';
import { toneDirective, toneSystem } from '../features/state-tone.js';
import { actionById, asleepFilterEnabled, economySnapshot, filterAsleep, isEconomyAction } from '../core/economy.js';
import { moodLabel } from '../features/schedule-mood.js';

// 每次进程启动生成一个短 bootId（启动时间戳 base36 + 4 位随机），
// 回合账本键改用 `${bootId}-${turn}`：重启后 turn 从 0 重数也不会和旧账本撞车。
const bootAt = Math.floor(Date.now() - process.uptime() * 1000);
export const bootId = bootAt.toString(36) + randomUUID().replace(/-/gu, '').slice(0, 4);
export function turnIdOf(turn) {
  return turn === null || turn === undefined ? null : bootId + '-' + turn;
}

// The wake message only starts a turn in the existing session. The decision
// itself lives in the injected system block, so the model keeps its full
// history instead of answering from a fresh, context-less request.
const wakeText = '（内部空闲检查）';
const maxReplyChars = 2048;
const message = (role, text) => ({ id:randomUUID(), role, source:{ kind: role === 'system' ? 'system-prompt' : 'companion-probe' },
  content:[{ type:'text', text }] });

// Operational diagnostics live next to the receipts, one file per DSH home.
// A failed write must never change probe behaviour, so every log call is best
// effort and swallows its own error.
export function openProbeLog(config) {
  const receipts = config.activityDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'),
    'companion-gate-test', 'receipts');
  const file = config.probeLogFile ?? join(dirname(receipts), 'probe.log');
  let ready = false;
  return line => {
    try {
      if (!ready) { mkdirSync(dirname(file), { recursive:true }); ready = true; }
      appendFileSync(file, new Date().toISOString() + ' ' + line + '\n');
    } catch { ready = false; }
  };
}

async function bounded(task, signal) {
  signal.throwIfAborted();
  let abort;
  const stop = new Promise((_,reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once:true });
  });
  try { return await Promise.race([task, stop]); }
  finally { signal.removeEventListener('abort', abort); }
}

export function mountProbe(ctx, config, modules, activity, report, writes, creation, pressure) {
  let options = probeOptions(config.probe);
  const log = openProbeLog(config);
  // state-core 由 host/dsh.js 装配后挂在模块上下文；没有它时只用 life.at() 回退。
  const stateCore = modules.stateCore ?? null;
  // `blockBuilder` is an offline-test seam: the real block always comes from
  // the policy module. It exists so the empty-block guard can be exercised
  // without a special production code path guessing at a broken budget.
  const buildBlock = typeof options.blockBuilder === 'function' ? options.blockBuilder : probeBlock;
  const turnStartMs = options.turnStartMs;
  const clock = createIdleProbe(options);
  const lifetime = new AbortController();
  let checking = false;
  let pendingProbe = null, pending = null, owner = null;
  let rest = null;
  // 桥接唤醒发出的主动交流：没有 probe followup 回执，靠主会话工具成功时补账奖励。
  let bridgeTalk = null;
  // 最近一次创作回执（提交失败/生成失败/成品没发出去）。只写进下一轮注入块，
  // 让她知道上一次为什么没成，不会一直占着块。
  let creativeNote = null;
  // 刚提交、还没写回执的创作任务：下一轮块构建时先看它是否已经失败，
  // 避免「job 已 failed、run().then 晚一拍」导致失败原因漏掉一轮。
  let pendingCreative = null;
  const creativeKinds = {'create.image':'image','sing.owner':'song','sing.group':'song'};
  const creativeKindOf = id => creativeKinds[id] ?? '';
  const creativeAudience = id => id === 'sing.group' ? 'group' : 'owner';
  const creativeLabel = kind => kind === 'song' ? '唱歌' : '生图';
  // 同一回合的 applyEvent 反馈增量，按 turnId 暂存，回合结束时并进 state-core 结算。
  const applied = new Map();
  let lastActivityAt = Date.now();
  // Chat context for the idle block only. It is a read-only memory of what the
  // bridge already delivered; no decision below reads it.
  let lastHumanAt = 0;
  let chat = [];
  // 最近一次 state-core 快照的修正后点数；advanceGame 用它把历史 after 也对齐，
  // 避免「注入块 56、历史 88」两套数。
  let lastSnapshot = null;
  // DSH 懒加载：主会话/游戏会话只在有人打开或收到消息时才创建。探针 tick 不能
  // 永远 agent-missing，所以用 agents.resume 兜底；30 秒退避，失败只记一行。
  let resumeAt = 0;
  let resumeInFlight = null;
  let lastResumeError = '';
  let orphanCheckAt = 0;
  const groupChat = /^group:/u.test(config.conversationKey ?? '');
  let bindingChecked = false, bindingMismatch = false, sectionLoggedFor = null;
  const sessionId = config.testSessionId;
  const game = openProbeGame(config);
  const gameSessionId = () => options.gameMode !== false && (options.gameMode || options.gameSessionId)
    ? options.gameSessionId || '' : sessionId;
  const gameSessions = new Set();
  function validateGameBinding(values) {
    if (values.gameMode !== false && values.gameSessionId === sessionId)
      throw new Error('游戏会话必须与主会话分开');
  }
  validateGameBinding(options);
  const split = () => gameSessionId() !== sessionId;
  if (split() && gameSessionId()) gameSessions.add(gameSessionId());
  const isGameSession = id => gameSessions.has(id);
  const actionSessionId = options.actionSessionId ?? '';
  const actionEnabled = !!actionSessionId && actionSessionId !== sessionId &&
    actionSessionId !== gameSessionId();
  if (actionEnabled && actionSessionId === sessionId) throw new Error('行动会话必须与主会话分开');
  let actionPersona = '';
  if (actionEnabled && options.actionPersonaFile) {
    try { actionPersona = readFileSync(options.actionPersonaFile, 'utf8').trim(); }
    catch (error) { report('probe.action-persona', error); }
  }
  const actionReady = () => actionEnabled && !!actionPersona;
  const isActionSession = id => actionReady() && id === actionSessionId;
  log('[probe] action config enabled=' + actionEnabled + ' ready=' + actionReady() +
    ' id=' + (actionSessionId || '-') + ' game=' + (gameSessionId() || '-') +
    ' personaChars=' + actionPersona.length);
  let actionReceipt = null;
  if (actionReady() && ctx.systemPrompt?.section) {
    ctx.systemPrompt.section({
      name:'companion-gate:action-persona', order:230, interpolate:false,
      text({ agent }) {
        if (agent?.session?.id !== actionSessionId) return '';
        return [actionPersona, toneSystem].filter(Boolean).join('\n\n');
      },
    });
  }
  function takeActionReceipt() {
    const receipt = actionReceipt;
    actionReceipt = null;
    return receipt;
  }
  function rememberActionReceipt(job, summary) {
    if (!job?.actionSessionId) return;
    actionReceipt = { at:Date.now(), choice:job.choice ?? '', summary:String(summary ?? '').slice(0,240) };
  }
  const restMinimum = config.restCreditMinMs ?? 900_000;
  const defaultLimits = config.gameHealth ?? {mood:[40,80],energy:[60,85]};
  const healthLimits = () => pressure?.health() ?? defaultLimits;
  // 随机事件只在第一次遇到时开交流窗口；发出去才算“说过了”，失败下一轮还能补。
  const eventToldFile = join(config.stateDir ?? join(homedir(), '.dsh', 'companion-gate-test', 'state'),
    'event-told.json');
  function toldEvents() {
    try {
      const value = JSON.parse(readFileSync(eventToldFile, 'utf8'));
      return new Set(Array.isArray(value?.ids) ? value.ids : []);
    } catch { return new Set(); }
  }
  function markEventTold(id) {
    if (!id) return;
    try {
      const ids = [...toldEvents()];
      if (!ids.includes(id)) ids.push(id);
      mkdirSync(dirname(eventToldFile), { recursive:true });
      writeFileSync(eventToldFile, JSON.stringify({ ids:ids.slice(-500), at:Date.now() }), 'utf8');
    } catch (error) { report('probe.event-told', error); }
  }
  function activeEvent(life) {
    const told = toldEvents();
    return (life?.stories ?? [])
      .filter(story => story?.id && !told.has(story.id) && Number(story.elapsedMin) <= 120)
      .sort((a,b) => (Number(b.elapsedMin) || 0) - (Number(a.elapsedMin) || 0))[0] ?? null;
  }
  const isIdle = agent => agent.status === 'idle' && !agent.inbox.hasPending;
  const matches = agent => agent?.session?.id === sessionId;
  // 主会话或游戏会话 agent 未创建时，让 DSH 从持久化会话恢复一个。
  // 注意：resume 可能很重，必须串行 + 30s 退避；失败不抛，只记 lastResumeError。
  async function resumeAgent(id, label) {
    if (!id) return null;
    const live = ctx.agents.get(id);
    if (live) return live;
    if (typeof ctx.agents.resume !== 'function') {
      lastResumeError = 'agents.resume unavailable';
      return null;
    }
    if (resumeInFlight) return null;
    if (Date.now() < resumeAt) return null;
    resumeAt = Date.now() + 30_000;
    resumeInFlight = (async () => {
      try {
        const handle = await ctx.agents.resume({ resumeSessionId:id });
        const agent = handle?.agent ?? ctx.agents.get(id) ?? null;
        if (agent) {
          lastResumeError = '';
          log('[probe] resume ok ' + label + '=' + id);
        } else {
          lastResumeError = 'resume returned no agent';
          log('[probe] resume empty ' + label + '=' + id);
        }
        return agent;
      } catch (error) {
        lastResumeError = error?.message ?? error?.name ?? 'resume failed';
        log('[probe] resume failed ' + label + '=' + id + ' error=' + lastResumeError);
        return null;
      } finally {
        resumeInFlight = null;
      }
    })();
    return resumeInFlight;
  }
  const owns = input => typeof input?.id === 'string' && (pendingProbe?.wakeId === input.id || pending?.id === input.id);
  const chars = text => [...text].length;
  // ── state-core：快照 / 注入 / 结算 ───────────────────────────────────
  const coreLayers = ['昼夜','日程','事件'];
  const signedNumber = value => Number.isFinite(value) ? (value > 0 ? '+' : '') + value : '—';
  function snapshotProblem(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return 'invalid_snapshot';
    if (!Number.isFinite(snapshot.mood) || !Number.isFinite(snapshot.energy)) return 'missing_mood_energy';
    if (!Array.isArray(snapshot.drivers) || snapshot.drivers.length < 3) return 'missing_drivers';
    if (snapshot.drivers.slice(0,3).some(row => !Number.isFinite(row?.mood) || !Number.isFinite(row?.energy)))
      return 'invalid_drivers';
    if (snapshot.drivers.every(row => row?.missing === true)) return 'missing_state';
    return '';
  }
  function takeSnapshot(sid, at) {
    // 每条提前返回都要留日志：以前 stateCore 为 null / forSession 取不到实例时是静默
    // return null，重启后 probe.log 里既没有 snapshot 行也没有 fallback 行，无法区分
    // 「没走到这」和「走了但拿不到实例」。reason 固定用这些词，便于 grep。
    let core = null;
    try { core = stateCore?.forSession?.(sid) ?? null; }
    catch (error) {
      log('[state-core] snapshot skipped reason=for-session-failed sid=' + sid +
        ' error=' + (error?.message ?? error?.name ?? 'unknown'));
      return null;
    }
    if (!stateCore) {
      log('[state-core] snapshot skipped reason=no-state-core sid=' + sid);
      return null;
    }
    if (!core || typeof core.snapshot !== 'function') {
      log('[state-core] snapshot skipped reason=no-core sid=' + sid);
      return null;
    }
    const atMs = at instanceof Date ? at.getTime() : at;
    if (!Number.isFinite(atMs)) {
      log('[state-core] snapshot skipped reason=invalid-at sid=' + sid + ' at=' + String(at));
      return null;
    }
    try {
      const snapshot = core.snapshot({at:atMs});
      const problem = snapshotProblem(snapshot);
      if (problem) throw new Error(problem);
      log('[state-core] snapshot at=' + new Date(atMs).toISOString() +
        ' mood=' + snapshot.mood + ' energy=' + snapshot.energy +
        (snapshot.correction ? ' correction=' + snapshot.correction.mood + '/' + snapshot.correction.energy : ''));
      lastSnapshot = snapshot;
      return snapshot;
    } catch (error) {
      log('[state-core] snapshot fallback: ' + (error?.message ?? error?.name ?? 'unknown') + ' sid=' + sid);
      return null;
    }
  }
  function stateCoreLine(snapshot) {
    const drivers = snapshot.drivers.slice(0,3).map((row,index) =>
      (coreLayers[index] ?? row.layer) + ' ' + signedNumber(row.mood) + '/' + signedNumber(row.energy))
      .join('、');
    return '（来自 state-core v1）心情 ' + snapshot.mood + '/100，精力 ' + snapshot.energy +
      '/100｜' + drivers;
  }
  // 把 life.at() 的原始点数和 state-core 的修正后点数对齐。不是只加 correction：
  // snapshot 还包含 feedback/pressure；所以直接用 snapshot 的终值覆盖，
  // 日程/时段/剩余时间等其它字段保持 life.at() 的原样。
  function alignLife(life, snapshot) {
    if (!life || !snapshot || !Number.isFinite(snapshot.mood) || !Number.isFinite(snapshot.energy)) return life;
    const moodPoints = Math.max(0, Math.min(100, Math.round(snapshot.mood)));
    const energy = Math.max(0, Math.min(100, Math.round(snapshot.energy)));
    const valence = moodPoints / 50 - 1;
    return {...life, energy, mood:{...life.mood, valence, label:moodLabel(valence)}};
  }
  // 只加一行对照，不改原块的排版：优先贴在“状态/精力”数值行后面。
  function withStateCore(block, snapshot, anchor) {
    if (typeof block !== 'string' || !block || !snapshot) return block;
    const lines = block.split('\n');
    const index = lines.findIndex(line => line.startsWith(anchor));
    if (index >= 0) lines.splice(index + 1, 0, stateCoreLine(snapshot));
    else lines.push(stateCoreLine(snapshot));
    return lines.join('\n');
  }
  function candidateDelta(job, choice) {
    const candidate = job?.candidates?.find?.(row => row.id === choice?.id);
    if (!Array.isArray(candidate?.delta)) return null;
    return {layer:'probe-game',source:'choice/' + choice.id,
      mood:Number.isFinite(candidate.delta[0]) ? candidate.delta[0] : 0,
      energy:Number.isFinite(candidate.delta[1]) ? candidate.delta[1] : 0};
  }
  // 把经济/社交行动的 delta 真正落进 feedback。state-core 的 settle 只是回执，
  // 下一次 snapshot 不会读回执；旧实现因此永远停在 41/56。这里在回执之后写一条
  // kind=probe.action 的 feedback 事件（有半衰期、日上限、乘数），下一次快照才动。
  function applyActionDelta(job, delta, at = Date.now(), choice = job?.choice) {
    if (!writes || !delta) return;
    const mood = Number.isFinite(delta.mood) ? delta.mood : 0;
    const energy = Number.isFinite(delta.energy) ? delta.energy : 0;
    if (!mood && !energy) return;
    const key = job?.receiptId || job?.id;
    if (typeof key !== 'string' || !key) return;
    try {
      const result = writes.applyEvent({
        eventId: operationKey('probe.action', key),
        kind: 'probe.action',
        occurredAt: at,
        source: {moduleId:'probe', operationId:key, stage:'committed'},
        facts: {delta:{mood,energy}, halfLifeH:3, choice:choice ?? null},
      }, {notify:false});
      log('[probe] action delta ' + signedNumber(mood) + '/' + signedNumber(energy) +
        ' choice=' + (choice ?? '-') + ' event=' + (result?.eventId ?? '-') +
        (result?.repeated ? ' repeated=true' : ''));
    } catch (error) { report('probe.action-delta', error); }
  }
  // state-writes 首次落账时回调；owner 是动作回合，pendingProbe 是决策回合。
  function observed(receipt) {
    const turn = owner?.turn ?? pendingProbe?.turn;
    const id = turnIdOf(turn);
    if (!id || !receipt?.delta) return;
    const row = {layer:'feedback',
      source:'state-writes#' + (receipt.kind ?? receipt.eventId ?? 'event'),
      mood:Number.isFinite(receipt.delta.mood) ? receipt.delta.mood : 0,
      energy:Number.isFinite(receipt.delta.energy) ? receipt.delta.energy : 0,
      eventId:receipt.eventId};
    const rows = applied.get(id) ?? [];
    if (rows.some(item => item.eventId === row.eventId)) return;
    applied.set(id,[...rows,row]);
  }
  function settleTurn(core, turnId, at, rows) {
    if (!core || !turnId || typeof core.settle !== 'function') {
      if (turnId) applied.delete(turnId);
      return;
    }
    try {
      const deltas = rows.filter(Boolean).map(({eventId, ...row}) => row);
      const result = core.settle({turnId,at,deltas});
      if (result?.ok) {
        log('[state-core] turn=' + turnId + ' before=' + result.before.mood + '/' + result.before.energy +
          ' after=' + result.after.mood + '/' + result.after.energy + ' applied=' + result.applied.length +
          (result.repeated ? ' repeated=true' : ''));
      } else {
        log('[state-core] settle failed turn=' + turnId + ' error=' + (result?.error ?? 'unknown'));
      }
    } catch (error) {
      log('[state-core] settle failed turn=' + turnId + ' error=' +
        (error?.message ?? error?.name ?? 'unknown'));
    } finally {
      applied.delete(turnId);
    }
  }
  // 睡着筛选默认关闭（data/probe.json 的 economy.asleepFilter，2026-12-05 主人定）：
  // 关掉时完全按额度/时段/精力闸门出候选，「赖床刷手机」这类命中 asleepActivity 的
  // 时段不再把社交/创作/餐点整段砍掉。开关仍保留，想恢复旧行为改成 true 即可，
  // 改完下一条消息生效（economy 的 mtime 缓存），不需要重启。
  function asleepFilterOn() {
    try { return asleepFilterEnabled(); }
    catch (error) { report('probe.asleep-filter', error); return false; }
  }
  function available(state, now) {
    // 主动搭话只去一个指定群；其他群保持被动。
    const talkGroupKey = () => {
      const raw = String(options.talkGroup ?? '').trim();
      if (!raw) return '';
      return raw.startsWith('group:') ? raw : 'group:' + raw;
    };
    const talkGroupToken = key => {
      try {
        const root = options.surfcoreRoot ?? resolveSurfcoreRoot();
        const state = JSON.parse(readFileSync(join(root, 'state', 'social-v2.json'), 'utf8'));
        return String(state.conversations?.[key]?.agentToken ?? '');
      } catch { return ''; }
    };
    const extra = !writes || groupChat || typeof ctx.tools.register !== 'function' ? [] :
      writableProbeActions.concat(split() ? [goalProbeAction] : [])
        .filter(action => action.targetType !== 'memory' || writes.writableMemory());
    const existing = allowedActions([...probeActions,...extra],state,now,options.groupActiveMs);
    let creative = [];
    if (typeof ctx.tools.register === 'function' && creation) {
      try { creative = creation.menuCandidates(state,{imagePerDay:options.creation?.imagePerDay ?? 1}) ?? []; }
      catch (error) { report('probe.creation-menu',error); }
    }
    // 睡着筛选默认关闭：filterAsleep 在 enabled !== true 时原样返回全部候选。
    const groupKey = talkGroupKey();
    return filterAsleep(existing.concat(creative)
      .filter(action => action.audience !== 'group' || Boolean(groupKey)),
    state, asleepFilterOn());
  }
  // 把一条创作回执插到注入块的状态行后面（与 state-core 对照行同一锚点）。
  function withCreativeNote(block) {
    if (!creativeNote) return block;
    if (Date.now() - creativeNote.at > 6 * 3_600_000) { creativeNote = null; return block; }
    if (typeof block !== 'string' || !block) return block;
    const line = creativeNote.text;
    const lines = block.split('\n');
    let index = lines.findIndex(row => statusLegendAnchor(row));
    if (index < 0) index = lines.findIndex(row => statusValueAnchor(row));
    if (index >= 0) lines.splice(index + 1, 0, line);
    else lines.push(line);
    creativeNote = null;
    return lines.join('\n');
  }
  // 在构建下一轮块之前补查一次刚提交的任务：失败原因必须进下一轮注入块。
  function refreshCreativeNote() {
    if (!pendingCreative) return;
    let job;
    try { job = creation.status(pendingCreative.jobId); }
    catch { pendingCreative = null; return; }
    if (job.status === 'failed' || job.status === 'unknown') {
      creativeNote = {at:Date.now(),text:failureNote(pendingCreative.kind,{stage:'generate',
        error:job.error || (job.status === 'unknown' ? '生成结果待核对' : '生成失败')})};
    }
    if (['done','failed','unknown','waiting_settings'].includes(job.status)) pendingCreative = null;
  }
  function track(id,patch) {
    if (!id) return;
    try { game.mark(id,patch); } catch (error) { report('probe.game-receipt',error); }
  }
  function cancelRest(result) {
    if (rest?.gameId) track(rest.gameId,{status:'cancelled',result,settledAction:[0,0]});
    rest = null;
  }

  // Compare the configured binding with the identity the host really exposes.
  // Printed once per mount, when the agent first becomes resolvable. A mismatch
  // makes the injected section empty by construction, so no ask is opened.
  function checkBinding() {
    if (bindingChecked) return;
    const bound = ctx.agents.get(sessionId);
    if (!bound) return;
    bindingChecked = true;
    const actual = bound.session?.id ?? null;
    bindingMismatch = actual !== sessionId;
    log('[probe] bind configured=' + sessionId + ' actual=' + (actual ?? 'absent') +
      ' match=' + !bindingMismatch);
    if (bindingMismatch) log('[probe] block: session_mismatch configured=' + sessionId + ' actual=' + actual);
  }
  checkBinding();

  // A process that died between ask and answer leaves one ask without a
  // result. Close every expired orphan once at mount; the deterministic result
  // id keeps repeated mounts from appending twice. Fresh asks stay pending:
  // a reload while a turn is still running must not cancel it.
  function reconcile() {
    orphanCheckAt = Infinity;
    let rows;
    try { rows = activity.list(); } catch (error) {
      report('probe.reconcile', error);
      log('[probe] reconcile failed ' + (error.code ?? error.name));
      orphanCheckAt = Date.now() + options.periodMs;
      return;
    }
    const answered = new Set(rows.filter(row => row.kind === 'result' && typeof row.askId === 'string')
      .map(row => row.askId));
    const now = Date.now();
    for (const ask of rows) {
      if (ask.kind !== 'ask' || typeof ask.id !== 'string' || answered.has(ask.id)) continue;
      const expiresAt = Number.isFinite(ask.expiresAt) ? ask.expiresAt
        : Number.isFinite(ask.at) ? ask.at + options.replyTimeoutMs : 0;
      if (expiresAt > now) {
        orphanCheckAt = Math.min(orphanCheckAt, expiresAt);
        continue;
      }
      try {
        activity.append({ id:ask.id + '/result', kind:'result', askId:ask.id, at:now, outcome:'invalid',
          reason:'interrupted', choice:null, summary:'上次空闲提问未回执' });
      } catch (error) {
        report('probe.reconcile', error);
        log('[probe] reconcile failed ' + (error.code ?? error.name));
        orphanCheckAt = now + options.periodMs;
        return;
      }
      log('[probe] reconcile ask=' + ask.id + ' ageMs=' + (now - (ask.at ?? now)) + ' -> interrupted');
    }
  }
  reconcile();

  // 探针的 system 只放**稳定规则手册**：游戏规则、行动怎么执行、加减分。
  // 当前状态/预测/候选表放在 wake 用户消息末尾；这样规则能命中缓存，
  // 只有每 15 分钟变化的那一段重新计费。
  ctx.systemPrompt.section({
    name: 'companion-gate:probe', order: 260, interpolate: false,
    text({ agent, signal }) {
      if (!agent || !signal || signal.aborted || agent.session?.id !== gameSessionId()) return '';
      return probeHandbook;
    },
  });
  // The wake envelope also carries the surrounding chat rows. Keep the newest
  // few in memory for 【最近私聊】/【群里在说】; missing rows simply omit the
  // block later.
  function observeHuman(content) {
    lastHumanAt = Date.now();
    const rows = readChatRows(content, config.conversationKey);
    const merged = new Map([...chat, ...rows].map(row => [row.key, row]));
    chat = sortChatRows([...merged.values()]).slice(-8);
  }
  ctx.on('agent/inbox/inserted', ({ agent, message:input }) => {
    if (!matches(agent) || owns(input)) return;
    const human = input.source?.kind === 'user';
    // 2026-12-05 再修：真人来信/窗口激活只暂停，不重置。旧 activity() 会把
    // 已走完的进度清零，用户说一句话就要再等 grace+period（默认 18 分钟）。
    // 暂停后 turn/end 的 resume 会保留剩余时间；到点时如果还忙，begin() 也不会抢跑。
    if (human) {
      observeHuman(input.content);
      clock.pause();
    }
    // A real person always wins: the pending round is void even if the model
    // already answered, and its late reply will not be read. 但不把下一轮
    // 重新锚到 +15 分钟：keepDue 让下一次 tick 在空闲后立刻按到点处理。
    if (pendingProbe && human)
      settle(pendingProbe, { outcome:'invalid', reason:'human', summary:'真人来信，作废本次空闲选择', keepDue:true });
    if (pending && human) finishJob(pending, 'human');
    cancelRest('真人活动打断');
    lastActivityAt = Date.now();
  });
  ctx.on('agent/status', ({agent,status}) => {
    if (!matches(agent)) return;
    lastActivityAt = Date.now();
    // DSH 的忙碌状态不保证以 idle 收尾（常见 running → 回合结束直接完成），
    // 所以 running 一律暂停；真正的恢复在 turn/end、settle、finishJob 里，
    // 不能只等这一条 idle 事件。pause()/resume() 都是幂等的。
    if (status === 'running') {
      if (!pendingProbe && !pending) cancelRest('主会话已唤醒');
      clock.pause();
    } else if (status === 'idle') clock.resume();
  });
  function writeGrant(turn) {
    const job = owner?.job;
    // 授权只属于主会话自己的动作回合。分裂模式里游戏会话的回合号是独立计数，
    // 不校验 owner.sessionId 时，两边回合号撞车会把游戏会话的 owner 当成
    // 主会话的授权（或反过来把主会话的普通回合判成"没有 grant"）。
    if (owner?.turn !== turn || !(owner.sessionId === sessionId || isActionSession(owner.sessionId)) || !job || pending !== job ||
        job.signal.aborted || job.generation !== clock.generation || job.lease?.aborted) return null;
    // 按动作 id 取整套授权（**唯一决定项是 job.choice，即本轮 choice.id**；
    // targetType 只在表里查不到该 id 时兜底）。一个动作往往先读后写：
    // 读工具全给、写目标按动作给，见 features/probe-actions.js 的 probeActionGrants。
    const spec = probeActionTools(job.choice, job.targetType);
    if (!spec) return null;
    return {targets:[...spec.targets],read:!!spec.read,calendar:!!spec.calendar,tools:[...spec.tools],
      action:job.receiptId,messageId:job.id,command:job.goal?.command,planScope:job.planScope ?? null};
  }
  function creationGrant(turn) {
    const job = owner?.job;
    if (owner?.turn !== turn || !(owner.sessionId === sessionId || isActionSession(owner.sessionId)) || !job?.creativeKind || pending !== job ||
        job.signal.aborted || job.generation !== clock.generation || job.lease?.aborted) return null;
    return {kinds:[job.creativeKind],auto:true,id:job.receiptId,reserved:!!job.gameId};
  }
  function actionWriteGrant() {
    return isActionSession(owner?.sessionId) ? writeGrant(owner.turn) : null;
  }
  function actionCreationGrant() {
    return isActionSession(owner?.sessionId) ? creationGrant(owner.turn) : null;
  }
  // 本回合放行的工具集合。guard / tools.restrict / preStep 三处共用同一份，
  // 不再各自假设"只有一个工具"。
  // 返回 null（不是空集合）= 本回合没有探针授权（普通用户对话）：调用方必须
  // 按会话原有权限放行，绝不能把"没有 grant"当成"全拒"。
  function allowedTools(turn) {
    if (creationGrant(turn)) return [creationTool];
    // 到期约定回合是只读核对：给日历读，否则「查看即将到期的约定」连日历都打不开。
    if (owner?.turn === turn && (owner.sessionId === sessionId || isActionSession(owner.sessionId)) &&
        owner.job?.kind === 'reminder')
      return [calendarReadName];
    return writeGrant(turn)?.tools ?? null;
  }
  const toolPermitted = (name, tools) => typeof name === 'string' && name !== '' &&
    tools.some(tool => toolAllowed(name,[tool]));
  // 未授权调用的可操作提示（2026-12-05 定稿）。
  // 旧实现只回一句"本探针回合未授权该工具"：turn=183 的待办是「自查记忆关键条目
  // 有没有丢」，她调 companion_memory_read 被这句挡回去后只能空手收尾、保留进度。
  // 现在拒绝理由里带上本轮 choice / 已开放的工具 / 该换哪个工具，让她在同一回合里
  // 自己换条路继续（比如改读日历，或明确"证据不足、不标完成"）。
  function denialReason(name, tools, action) {
    const allow = Array.isArray(tools) ? tools : [];
    const head = '本探针回合未授权该工具：' + name + '（choice=' + (action ?? '-') + '）。';
    if (!allow.length)
      return head + '本轮没有开放任何工具，请说明情况后收尾，不要硬调。';
    const list = '本轮开放：' + allow.join('、') + '。';
    if (toolAllowed(name,[memoryReadName]) || toolAllowed(name,[calendarReadName])) {
      const reads = allow.filter(tool => tool === calendarReadName || tool === memoryReadName);
      return head + (reads.length ? '请改用本轮开放的只读工具取证：' + reads.join('、') + '；' : '') +
        '证据不足就保留原进度，不要标记完成。' + list;
    }
    // BUG2：schedule.view 是只读动作，但「看完想顺手记一笔」是正常需求。
    // 别只回「没权限」——直接告诉她本回合只读、想改该换哪个动作。
    if (action === 'schedule.view' && (toolAllowed(name,[updateName]) ||
        toolAllowed(name,['companion_calendar_write'])))
      return head + '本轮只读；要改请选择 plan.arrange 或 memory.diary。' + list;
    if (toolAllowed(name,[updateName]) || toolAllowed(name,['companion_calendar_write']))
      return head + '本轮没有写权限，请不要保存或改日程；只汇报核对结果，证据不足时保留原进度。' + list;
    if (toolAllowed(name,[creationTool]))
      return head + '创作不在本轮开放；create.image/sing.* 由探针直连执行，直接说明结果收尾即可。' + list;
    if (toolAllowed(name,['qq_send_message','qq_reply','qq_send_sticker','qq_send_voice']))
      return head + '本轮只做内部动作，不对外发消息；要对主人说的话留到下次对话。' + list;
    return head + list + '请改用其中之一，或说明情况后收尾。';
  }
  // 动作回合不再裁剪工具 schema：她按当前局面自己挑。保留游戏会话只返回 ID，
  // 以及普通会话原有的工具策略；探针动作轮不再做 allow-list 拦截。
  ctx.tools.guard(exec => {
    const sid = exec.agent?.session?.id;
    if (isGameSession(sid)) return '游戏会话只返回选择 ID';
    if (!owner || owner.sessionId !== sid) return;
    return;
  });

  function clearOwner() {
    const old = owner;
    owner = null;
    old?.release?.();
  }
  function clearTurnStart(job) {
    if (job?.turnStartTimer) { clearTimeout(job.turnStartTimer); job.turnStartTimer = null; }
  }
  // 动作回合的事前框架：明确本轮 choice、允许工具、读写边界、收尾要求和禁发消息。
  // 只在 system 块里加 5 行；不做这件事时，模型只能靠 schema 猜，实机 turn=191
  // 连续 4 步换关键词查记忆、第 5 步被步数上限拒掉，就是没有事前引导的形态。
  function actionFrame(job, tools) {
    const id = job?.choice ?? '-';
    const label = job?.label ?? id;
    const list = tools?.length
      ? '工具全部可用；与本次行动最相关的是：' + tools.join('、') + '。按需要挑，不要为了用工具而用。'
      : '工具全部可用，自行判断；没有合适的工具就直接收尾。';
    const write = job?.targetType
      ? '本回合可写目标：' + job.targetType +
        (Array.isArray(tools) && tools.includes(calendarWriteName)
          ? ' 和 calendar（只补缺失日程，不改已有计划）' : '') + '。'
      : '本回合只读，不要写日程/记忆。';
    const canNotify = Array.isArray(tools) && tools.includes('companion_notify_owner');
    const canVoice = Array.isArray(tools) && tools.includes('companion_send_voice');
    const canSend = (!canVoice && Array.isArray(tools) && tools.includes('qq_send_message')) || canVoice;
    const heading = canSend ? '【主动搭话】' : '【内部行动】';
    const writeLine = canSend ? '本回合用于主动联系，不写日程/记忆。' : write;
    const notify = canNotify
      ? '需要主人配合或要数据时，可以用 companion_notify_owner 发一条主人私聊；发完以回执为准，但这不等于待办完成，仍按证据保留进度。'
      : '';
    const send = canSend
      ? (canVoice
        ? '本回合允许发 QQ 语音：用 companion_send_voice 发 1 条语音；不要群发、不要刷屏、不要解释系统。'
        : '本回合允许发 QQ：用 qq_send_message 发 1~2 条自然的话；不要群发、不要刷屏、不要解释系统。')
      : '';
    // 行动会话看不到主会话聊过的内容，主动搭话最容易把「已经记过的吃饭/出门」
    // 当成新问题反复问。日历是两边共用的真相，先查再开口。
    const scheduleHint = canSend
      ? '日程提醒：吃饭、睡觉、出门、约定这类事，先用 ' + calendarReadName +
        ' 查当天日程；已经记过就别再问、不要重复提；查不到也别为了补日程反复追问，换个话题；本轮只读，发现没记就提醒主会话更新。'
      : '';
    const planScope = job?.planScope
      ? '本回合可更新计划 ' + job.planScope.planId + ' 在 ' + job.planScope.date +
        ' 的记录；同一计划同一天的其他事项有证据也可以更新，不要跨计划/跨日期。' +
        '先读 ' + job.planScope.date + ' 的日历核对，不要读前一天。'
      : '';
    const goalDate = job?.goal?.deadline ? '对应事项日期：' + job.goal.deadline + '。' : '';
    let currentDate = '';
    try {
      const nowLife = modules.life.at();
      if (nowLife?.date) currentDate = '本回合当前日期时间：' + nowLife.date +
        (nowLife.time ? ' ' + nowLife.time : '') + '。';
    } catch { /* life 不可用时只靠事项日期 */ }
    let recent = '';
    try {
      const rows = options.recentHistory?.() ?? [];
      if (rows.length) recent = '【最近对话】\n' +
        rows.map(row => (row.role === 'user' ? '主人：' : '我：') + row.text).join('\n');
    } catch { /* 主会话拿不到就只靠日程 */ }
    return [
      heading + id + '（' + label + '）',
      '本轮只允许这些工具：' + list + '。',
      ...(job?.tone ? [job.tone] : []),
      planScope,
      goalDate,
      currentDate,
      recent,
      writeLine + '完成与否以保存回执为准；没有回执就说明证据不足、保留原进度。',
      '最多查 3 次；查不到就收尾，不要反复换关键词空转。',
      send || notify || '这是内部回合：不要调用 QQ 工具，不要对外发消息。',
      scheduleHint,
    ].filter(Boolean).join('\n');
  }
  function claim(agent, input, turn) {
    const claimant = agent.session?.id;
    if (pendingProbe && claimant === gameSessionId() && input.id === pendingProbe.wakeId) {
      pendingProbe.turn = turn;
      pendingProbe.turnAt = Date.now();
      clearTurnStart(pendingProbe);
      log('[probe] claim turn=' + turn + ' kind=probe');
      log('[probe] grant choice=- allow=[] kind=probe');
      owner = { turn, job:pendingProbe, kind:'probe', messageId:input.id,sessionId:claimant };
      owner.release = agent.ctx.tools.restrict({ allow:[] });
      return null;
    }
    const actionClaimant = pending?.actionSessionId || sessionId;
    if (claimant !== actionClaimant || !pending || input.id !== pending.id) return null;
    // Restrict inherited tools for this one turn. The execution guard also
    // covers agent-local tools. End the turn if local capabilities remain.
    owner = { turn, job:pending, kind:pending.kind, messageId:input.id,sessionId:claimant };
    // 动作回合的 turn/turnAt 从这里带进 finishJob，结算用现有回合标识做幂等键。
    pending.turn = turn;
    pending.turnAt = Date.now();
    const tools = allowedTools(turn) ?? [];
    // 授权集合必须能从日志一行读出来：choice 相同 → allow 必须相同。
    // source=table 表示这张表按 choice.id 命中；targetType 分支只服务表里没有的
    // 自定义动作。以后再现"决策与授权错配"时，先 grep 这一行，再看 guard 的拒绝理由。
    const source = pending.creativeKind ? 'creation'
      : Object.hasOwn(probeActionGrants,pending.choice ?? '') ? 'table'
        : pending.targetType ? 'targetType' : 'none';
    log('[probe] grant choice=' + (pending.choice ?? '-') + ' allow=[' + tools.join(',') + ']' +
      ' kind=' + (pending.kind ?? '?') + ' source=' + source +
      (pending.creativeKind ? ' creative=' + pending.creativeKind : '') +
      (tools.length ? '' : ' (空集合：本轮所有工具都会被拒)'));
    if (pending.signal?.aborted || pending.generation !== clock.generation) return '';
    return [actionFrame(pending, tools), pending.text].filter(Boolean).join('\n\n');
  }
  function reply(turn, text, sid = sessionId) {
    if (owner?.turn === turn && owner.sessionId === sid && owner.kind !== 'probe' && text?.trim()) owner.job.replied = true;
    const job = pendingProbe;
    if (!job || sid !== gameSessionId() || job.turn !== turn || typeof text !== 'string' || !text) return;
    job.text = (job.text + '\n' + text).slice(0, maxReplyChars);
  }
  function settle(job, result) {
    if (pendingProbe !== job) return false;
    pendingProbe = null;
    sectionLoggedFor = null;
    if (job.timer) { clearTimeout(job.timer); job.timer = null; }
    clearTurnStart(job);
    if (job.game && result.outcome === 'invalid')
      track(job.id,{status:'invalid',result:result.summary,settledAction:[0,0]});
    try {
      activity.append({ id:job.id + '/result', kind:'result', askId:job.id, at:Date.now(), outcome:result.outcome,
        choice:result.choice?.id ?? null,
        ...(result.choice?.periods ? { periods:result.choice.periods } : {}),
        ...(result.reason ? { reason:result.reason } : {}), summary:result.summary });
    } catch (error) { report('probe.receipt', error); }
    log('[probe] settle outcome=' + result.outcome + ' reason=' + (result.reason ?? '-') +
      ' choice=' + (result.choice?.id ?? '-') + ' ask=' + job.id);
    // 游戏回合里休息/等待不另开动作回合，就在决策回合结束时把候选 delta 记进账本。
    if (writes && stateCore && job.game && result.outcome === 'choice' && !result.skipDelta &&
        (result.choice?.id === 'rest' || result.choice?.id === 'wait' || isEconomyAction(result.choice?.id))) {
      const turnId = turnIdOf(job.turn);
      try {
        const rows = [candidateDelta(job,result.choice), ...(applied.get(turnId) ?? [])];
        settleTurn(stateCore.forSession(gameSessionId()), turnId, job.turnAt ?? Date.now(), rows);
      } catch (error) {
        log('[state-core] settle failed turn=' + (turnId ?? '?') + ' error=' +
          (error?.message ?? error?.name ?? 'unknown'));
      }
      // 先落回执（before/after 是行动前态），再落 feedback；顺序反了会把 delta
      // 算进 before，回执和下一次快照会双重计数。
      if (isEconomyAction(result.choice?.id))
        applyActionDelta(job, candidateDelta(job,result.choice), job.turnAt ?? Date.now(), result.choice.id);
    }
    if (result.keepDue) {
      // 真人插进来：本轮到点作废，但不要把下一轮重新锚到 +15 分钟。
      // finish(…,0) 把 due 落在“此刻”，pause 冻结；turn/end 的 resume
      // 会把暂停时长补回去，下一次 tick 立刻按“到点”处理。
      clock.finish(job.lease, 0);
      clock.pause();
    } else if (!result.keepLease) {
      // clock.finish 用「此刻 + 周期」重新锚定下一轮并清掉忙时暂停点；
      // 这声 resume 兜住租约已被 activity() 作废、finish 提前返回的分支（幂等）。
      clock.finish(job.lease, result.choice?.periods ?? 1);
      clock.resume();
    }
    return true;
  }
  function finishJob(job, reason) {
    if (pending !== job) return;
    clearTimeout(job.timer);
    pending = null;
    job.controller.abort();
    // 自主创作额度/预留已停用：创作只走探针直连链路（end 里直接 submit），
    // 这里不再调用 creation.finishAuto。
    const hasTool = !!(job.targetType || job.creativeKind || job.talk);
    const completed = job.talk ? !!job.sent : hasTool ? !!job.saved : reason === 'completed' && job.replied;
    // 待办动作提醒了主人、但数据/回执还没回来：不是“执行失败”，而是部分完成、保留进度。
    const partial = !completed && hasTool && !!job.notified && reason === 'completed';
    // plan.complete 可能核对后确认“今天已经都做完了/没有可改项”，没有写回执是正常收尾。
    // 只有在确实回复、没有失败回执时才把 no_save 标成 checked，避免掩盖真实写失败。
    const checked = !completed && !partial && job.choice === 'plan.complete' &&
      reason === 'completed' && !!job.replied && !job.failure;
    const outcome = completed ? job.creativeKind ? 'accepted' : 'completed'
      : partial ? 'partial' : checked ? 'checked' : 'interrupted';
    const detail = job.talk && !job.sent && reason === 'completed' ? 'no_send_receipt'
      : partial ? 'notified_no_save'
      : checked ? 'checked_no_change'
      : hasTool && !completed && reason === 'completed' ? 'no_save_receipt'
      : reason === 'completed' && !job.replied && !completed ? 'no_reply' : reason;
    track(job.gameId,{
      status:completed ? job.creativeKind ? 'accepted' : 'done' : partial ? 'partial' : checked ? 'done' : 'failed',
      result:completed ? job.creativeKind ? '任务受理' : job.completed ?? '保存成功'
        : partial ? '已提醒主人，原进度保留，等数据/回执'
        : checked ? '已核对，本轮没有需要改的记录'
        : [(job.failure ?? (job.goal ? '未确认完成，原进度保留' : '主会话未返回成功回执')),
          job.creativeKind ? '额度已返还' : ''].filter(Boolean).join('，'),
      goalImpact:completed && job.targetType ? (job.targetType === 'memory' ? '日记 +1' : job.goal ? '原事项进度 +1' : '计划 +1') : '无',
      ...(job.creativeKind && job.saved ? {jobId:job.saved.itemId,settledAction:null} : {settledAction:[0,0]}),
    });
    try {
      activity.append({ id:job.receiptId, kind:'action', askId:job.askId, at:Date.now(),
        choice:job.choice, outcome, reason:detail,
        ...(job.goal ? {goalKey:job.goal.key} : {}),
        ...(job.saved ? {operationId:job.saved.operationId,itemId:job.saved.itemId} : {}),
        summary:job.saved ? (job.creativeKind ? '创作已受理 ' : '已保存 ') + job.label
          : completed ? (job.talk && job.sentText ? (job.completed ?? '主动联系已发出') + '：' + job.sentText : job.completed) : partial ? '已提醒主人，原进度保留：' + job.label
          : checked ? '已核对，无需改动：' + job.label
          : '未确认完成：' + job.label });
    } catch (error) { report('probe.receipt', error); }
    log('[probe] job kind=' + job.kind + ' choice=' + job.choice + ' outcome=' + outcome + ' reason=' + detail);
    if (job.actionSessionId) {
      const actionSummary = completed
        ? (job.creativeKind ? '创作已受理'
          : job.talk ? '已主动联系' + (job.sentText ? '：' + job.sentText : '')
          : job.completed ?? '已完成')
        : checked ? '已核对，无需改动' : partial ? '已提醒主人，原进度保留' : '行动未完成';
      rememberActionReceipt(job, job.label
        ? (job.talk ? '已主动联系（' + job.label + '）' + (job.sentText ? '：' + job.sentText : '')
          : actionSummary + '：' + job.label)
        : actionSummary);
    }
    // 动作回合结束：候选 delta + 同 turnId 的 applyEvent 反馈增量交给 state-core。
    // 失败只记日志，不影响本回合的 outcome / 回执 / 时钟。
    if (writes && stateCore && job.kind === 'action') {
      const turnId = turnIdOf(job.turn);
      // 主动搭话没成功发出就不结算这次交流的 delta。
      const actionDelta = job.talk && !job.sent ? null : (job.delta ?? null);
      if (turnId) {
        try {
          const rows = [actionDelta, ...(applied.get(turnId) ?? [])];
          settleTurn(stateCore.forSession(sessionId), turnId, job.turnAt ?? Date.now(), rows);
        } catch (error) {
          log('[state-core] settle failed turn=' + turnId + ' error=' +
            (error?.message ?? error?.name ?? 'unknown'));
        }
      }
      // 动作回合的候选 delta（目前只有非经济动作会是 0/0）；经济动作在探针里
      // 自结算，不走主会话动作回合，这里对 0/0 自动跳过。
      if (actionDelta) applyActionDelta(job, actionDelta, job.turnAt ?? Date.now());
    }
    clock.finish(job.lease, 1);
    // 动作/提醒回合结束：计时恢复。finish 已经锚定了下一周期，resume 只清暂停点。
    clock.resume();
    if (job.kind === 'reminder') clock.activity();
  }
  function followup(agent, job, prompt) {
    const input = message('user', prompt);
    pending = { ...job, id:input.id, replied:false, sessionId:agent.session?.id ?? sessionId };
    const current = pending;
    current.timer = setTimeout(() => finishJob(current, 'timeout'), options.replyTimeoutMs);
    current.timer.unref?.();
    try { agent.followup(input); }
    catch (error) { finishJob(current, 'followup_failed'); throw error; }
    log('[probe] followup issued turn=? kind=' + job.kind);
  }
  // Turn boundaries are reported by the host for the bound session. They are
  // the only proof that a followup actually opened a turn.
  function start(turn,sid = sessionId) {
    log('[probe] turn/start turn=' + turn);
    lastActivityAt = Date.now();
    if (owner?.sessionId === sid && owner.turn !== turn) clearOwner();
  }
  // 选中创作行动后的真实执行链：submit → creation.run（轮询/落盘/归档/发送）。
  // 决策回合在这里就结算（唱歌仍按候选 delta 入账），成品回执异步补进游戏账本。
  function startCreative(job,choice,kind,summary) {
    const audience = creativeAudience(choice.id);
    const refDetails = kind === 'image'
      ? (creation.defaultRefDetails?.('image') ?? [])
      : [];
    const request = creationRequest(kind,job.life ?? modules.life.at(),audience,
      {refs:refDetails,choice:choice.id});
    const refs = refDetails.map(row => row.id);
    if (refs.length) request.refs = refs;
    const delta = job.candidates.find(action => action.id === choice.id)?.delta ?? [0,0];
    const economicRow = kind === 'song' ? actionById(choice.id) : null;
    const receiptId = job.id + '/action';
    let submitted;
    try {
      submitted = creation.submit(request,{kind:'probe',id:job.id,receiptId});
    } catch (error) {
      const detail = error.stateCode ? error.message : '提交创作任务失败';
      creativeNote = {at:Date.now(),text:failureNote(kind,{stage:'submit',error:detail})};
      track(job.game ? job.id : null,{choice:choice.id,status:'failed',
        result:'创作未提交：'+safeText(detail,50),settledAction:[0,0]});
      log('[probe] creation submit failed kind=' + kind + ' code=' + (error.stateCode ?? error.name));
      settle(job,{outcome:'choice',choice,summary,skipDelta:true});
      return;
    }
    if (economicRow && economicRow.audience !== 'self' && pressure)
      pressure.contact(economicRow.audience,Date.now());
    pendingCreative = {jobId:submitted.id,kind};
    track(job.game ? job.id : null,{choice:choice.id,status:'accepted',result:'创作已提交',
      jobId:submitted.id,settledAction:delta,nextAt:Date.now()+options.periodMs});
    try {
      activity.append({id:receiptId,kind:'action',askId:job.id,at:Date.now(),choice:choice.id,
        outcome:'accepted',summary:'创作已提交 ' + safeText(submitted.title,30),itemId:submitted.id});
    } catch (error) { report('probe.receipt',error); }
    settle(job,{outcome:'choice',choice,summary});
    log('[probe] creation submit kind=' + kind + ' job=' + submitted.id);
    void creation.run(request,{kind:'probe',id:job.id},{intervalMs:options.creationPollMs ?? 500})
      .then(result => {
        if (!result.ok) {
          if (!result.job || pendingCreative?.jobId === result.job.id)
            creativeNote = {at:Date.now(),text:failureNote(kind,result)};
          pendingCreative = null;
          track(job.game ? job.id : null,{status:'failed',result:safeText(result.error,60),
            ...(result.job ? {jobId:result.job.id} : {})});
          log('[probe] creation failed kind=' + kind + ' stage=' + result.stage +
            ' error=' + safeText(result.error,80));
          return;
        }
        pendingCreative = null;
        // 不能只干巴发一张图/一段音频：发送成功后补一句配文。
        if (result.delivery?.status === 'submitted' && typeof config.sendCaption === 'function') {
          const caption = creativeCaption(kind,job.life ?? modules.life.at(),audience);
          void Promise.resolve(config.sendCaption(caption))
            .catch(error => report('probe.creation-caption',error));
        }
        track(job.game ? job.id : null,{status:'done',
          result:result.delivery?.status === 'submitted' ? '作品已保存并已发送' : '作品已保存',
          jobId:result.job.id,assetId:result.asset.id});
        if (result.delivery?.status !== 'submitted') creativeNote = {at:Date.now(),text:deliveryNote(result,kind)};
        log('[probe] creation done kind=' + kind + ' job=' + result.job.id +
          ' asset=' + result.asset.id + ' delivery=' + (result.delivery?.status ?? 'none'));
      })
      .catch(error => {
        report('probe.creation',error);
        pendingCreative = null;
        creativeNote = {at:Date.now(),text:failureNote(kind,{stage:'generate',error:error.message})};
        log('[probe] creation crashed kind=' + kind + ' ' + (error?.name ?? 'error'));
      });
  }
  function end(turn, reason,sid = sessionId) {
    log('[probe] turn/end turn=' + turn + ' reason=' + (reason ?? 'unknown'));
    lastActivityAt = Date.now();
    // 探针自己的回合（决策/动作）由 settle()/finishJob() 里的 clock.finish 重新
    // 锚定，这里再 resume 会把刚锚定的周期又拉长；普通回合结束时必须把忙时暂停
    // 的进度接回去——DSH 不一定会再发 idle。
    const internal = turn != null && ((owner?.turn === turn && owner.sessionId === sid) ||
      (pendingProbe?.turn === turn && sid === gameSessionId()));
    if (!internal && !pendingProbe && !pending) clock.resume();
    if (owner?.turn === turn && owner.sessionId === sid) {
      const { job, kind } = owner;
      clearOwner();
      if (kind !== 'probe') finishJob(job, job.generation === clock.generation ? (reason ?? 'unknown') : 'activity');
    }
    const job = pendingProbe;
    if (!job || job.turn !== turn || sid !== gameSessionId()) return;
    clearTurnStart(job);
    if (reason !== 'completed' || job.generation !== clock.generation) {
      settle(job, { outcome:'invalid', reason:job.generation !== clock.generation ? 'activity' : (reason ?? 'turn'),
        summary:'空闲选择回合未正常完成' });
      return;
    }
    const picked = job.game ? chooseGameAction(job.text,job.candidates) : null;
    const choice = job.game ? picked && {id:picked.id,periods:1} : parseProbeReply(job.text, job.candidates, options);
    if (!choice) {
      settle(job, { outcome:'invalid', reason:'unparsed', summary:'模型未返回有效候选' });
      return;
    }
    const label = job.candidates.find(action => action.id === choice.id)?.label ?? choice.id;
    const summary = choice.id === 'rest'
      ? '选择继续休息 ' + choice.periods + ' 个周期'
      : '选择' + label;
    if (job.game && choice.id === 'wait') {
      track(job.id,{choice:'wait',status:'waiting',result:'等待至复查时点',settledAction:[0,0],nextAt:Date.now()+options.periodMs});
      settle(job,{outcome:'choice',choice,summary});
      return;
    }
    if (choice.id === 'rest') {
      const duration = options.periodMs * choice.periods;
      const now = Date.now();
      const current = modules.life.at(new Date(now));
      if (writes && canRest(current,duration,restMinimum))
        rest = {id:job.id,at:now + duration,generation:job.generation,gameId:job.game ? job.id : undefined,
          periods:choice.periods};
      if (job.game) track(job.id,{choice:'rest',status:rest?.gameId === job.id ? 'resting' : 'cancelled',
        result:rest?.gameId === job.id ? '休息进行中' : '休息条件已变化',nextAt:now+duration});
      settle(job, { outcome:'choice', choice, summary });
      return;
    }
    // 创作链路：create.image / sing.* 由探针直接 submit → 轮询 → 落盘 → 发送，
    // **不开主会话行动回合**（选中即结算候选 delta，唱歌沿用它）。
    // 不允许出现「开了动作回合、却只放行 update/calendar」这种错配：创作动作
    // 需要的工具是 companion_create，而它的执行链在探针里，不该交给主会话。
    const creativeId = creativeKindOf(choice.id);
    if (creativeId) {
      if (!creation) {
        // 创作模块没装配（例如面板里关掉 creation）：更不该开一个没有创作工具的
        // 动作回合——那只会让她干等到 no_save_receipt。
        log('[probe] action skipped choice=' + choice.id + ' reason=creation_unavailable');
        settle(job, { outcome:'choice', choice, summary, skipDelta:true });
        return;
      }
      startCreative(job,choice,creativeId,summary);
      return;
    }
    // 数值经济行动是自结算项：不另开主会话动作回合，选中即按候选 delta 入账，
    // 同时把对应一路的交流 CD 重置（互动记录写进 pressure 的 contact 流）。
    const economic = job.game ? actionById(choice.id) : null;
    const eventTalk = job.game && choice.id === 'event.tell' && job.event
      ? {audience:'owner',label:'跟主人说刚才的事'} : null;
    const talk = job.game && (['talk.owner','talk.group','comfort.owner','comfort.group','snack.owner','snack.buy',
      'voice.owner','voice.group'].includes(choice.id))
      ? economic : eventTalk;
    if (talk) {
      void startTalkAction(job,choice,talk,summary);
      return;
    }
    if (economic) {
      const now = Date.now();
      const delta = job.candidates.find(action => action.id === choice.id)?.delta ?? [economic.mood,economic.energy];
      track(job.id,{choice:choice.id,status:'done',result:'经济行动已入账',
        settledAction:delta,nextAt:now+options.periodMs});
      if (economic.audience !== 'self' && pressure) pressure.contact(economic.audience,now);
      settle(job, { outcome:'choice', choice, summary });
      return;
    }
    if (job.game) track(job.id,{choice:choice.id,goal:picked.goal?.title,status:'reserved',result:'等待主会话',nextAt:Date.now()+options.periodMs});
    settle(job, { outcome:'choice', choice, summary, keepLease:true });
    void act(job, choice);
  }
  // 主动搭话（talk.owner / talk.group）：不能像自拍/吃饭那样只自结算，
  // 必须真的开一个主会话动作回合，让模型用 qq_send_message 把话发出去。
  // delta 留到 finishJob 统一入账；动作回合失败就不算这次交流。
  // 主动搭话默认只去一个指定群；其他群继续被动。UI 可改，留空则群聊动作不出现。
  const talkGroupKey = () => {
    const raw = String(options.talkGroup ?? '').trim();
    if (!raw) return '';
    return raw.startsWith('group:') ? raw : 'group:' + raw;
  };
  const talkGroupToken = key => {
    try {
      const root = options.surfcoreRoot ?? resolveSurfcoreRoot();
      const state = JSON.parse(readFileSync(join(root, 'state', 'social-v2.json'), 'utf8'));
      return String(state.conversations?.[key]?.agentToken ?? '');
    } catch { return ''; }
  };
  // 主动交流也复用桥的常规唤醒 prompt；只把“要干什么”追加在后面。
  const bridgeActionPrompt = async (key, reason) => {
    try {
      const root = options.surfcoreRoot ?? resolveSurfcoreRoot();
      const token = readFileSync(join(root, 'state', 'console-token'), 'utf8').trim();
      const response = await fetch('http://127.0.0.1:3100/api/socialV2/action-prompt', {
        method:'POST',
        headers:{ 'x-console-token':token, 'content-type':'application/json' },
        body:JSON.stringify({ key, reason }),
        signal:AbortSignal.timeout(5000),
      });
      if (!response.ok) return '';
      const body = await response.json().catch(() => null);
      return typeof body?.prompt === 'string' ? body.prompt : '';
    } catch { return ''; }
  };

  const bridgeWakeAction = async (key, reason, instruction) => {
    try {
      const root = options.surfcoreRoot ?? resolveSurfcoreRoot();
      const token = readFileSync(join(root, 'state', 'console-token'), 'utf8').trim();
      const response = await fetch('http://127.0.0.1:3100/api/socialV2/wake', {
        method:'POST',
        headers:{ 'x-console-token':token, 'content-type':'application/json' },
        body:JSON.stringify({ key, reason, instruction }),
        signal:AbortSignal.timeout(5000),
      });
      if (!response.ok) return false;
      const body = await response.json().catch(() => null);
      return body?.ok === true;
    } catch { return false; }
  };

  async function startTalkAction(job,choice,talk,summary) {
    // 需要交流的主动动作直接走主会话：行动会话只剩紧凑框架，容易失忆；
    // 主会话已有完整人设/历史，只补一条类似桥接唤醒的指令即可。
    const mainTalk = options.mainTalk !== false;
    let target = mainTalk ? sessionId : (actionReady() ? actionSessionId : sessionId);
    let agent = ctx.agents.get(target);
    if (!agent && target !== sessionId) {
      agent = await resumeAgent(target, 'action');
      if (!agent) {
        log('[probe] action session missing, fallback main');
        target = sessionId;
        agent = ctx.agents.get(sessionId);
      }
    }
    if (!agent) {
      settle(job,{outcome:'invalid',reason:'agent-missing',summary:'行动会话不在线，主动搭话作废'});
      return;
    }
    const audienceGroup = talk.audience === 'group';
    const isVoice = String(choice.id).startsWith('voice.');
    const key = audienceGroup ? talkGroupKey() : (config.conversationKey ?? '');
    if (!key) {
      settle(job,{outcome:'invalid',reason:'target-missing',summary:'没有指定主动搭话的群'});
      return;
    }
    const audience = audienceGroup ? '群聊 ' + key : '主人私聊';
    const controller = new AbortController();
    const receiptId = job.id + '/action';
    const event = job.event;
    const special = event
      ? '【随机事件·跟主人说】刚刚发生了：' + String(event.kind ?? '') + '｜' +
        String(event.tag ?? '') + '｜' + String(event.text ?? '') +
        '。不管好事坏事，用 qq_send_message 给主人发 1~2 条自然的话，由你决定怎么说；不要解释系统，不要写成报告。'
      : isVoice
        ? (audienceGroup
          ? '【发语音·找群友】你想在群里说句话，用 companion_send_voice 发一条语音。'
          : '【发语音·找主人】你想跟主人说句话，用 companion_send_voice 发一条语音。')
        : choice.id === 'comfort.owner'
        ? '【找主人诉苦】你现在心情很低，想找主人说两句。结合当前日程和最近对话，用 qq_send_message 发 1~2 条自然的话，说明你现在的状态和想要一点安慰；不要硬撑，也不要解释系统。'
        : choice.id === 'comfort.group'
          ? '【找群友诉苦】你现在心情很低，想在群里说两句。结合当前日程和最近对话，用 qq_send_message 发 1~2 条自然的话，说明你现在的状态；不要硬撑，也不要解释系统。'
        : choice.id === 'snack.owner'
          ? '【垫口求助】你现在精力很低，刚给自己垫了一口（在话里自然说清吃了什么、什么情况），然后用 qq_send_message 给主人发 1~2 条自然的话报备；不要刷屏，不要解释系统。'
        : choice.id === 'snack.buy'
          ? '【买零食】你刚给自己买了点零食垫肚子，具体买什么由你决定；用 qq_send_message 给主人发 1~2 条自然的话，说说买了什么、为什么买，不要解释系统，也不要写成报告。'
          : '【主动搭话】现在没有紧急任务，你想在' + audience + '说两句。';
    const token = isVoice ? '' : audienceGroup ? talkGroupToken(key)
      : (typeof config.qqToken === 'function' ? config.qqToken() : '');
    if (!isVoice && audienceGroup && !token) {
      settle(job,{outcome:'invalid',reason:'token-missing',summary:'目标群没有可用的会话令牌'});
      return;
    }
    const credential = token
      ? '会话 key=' + key + '，【会话令牌】' + token + '（发送时 token 参数就用它）'
      : '会话 key=' + key + '，token 用最近一次桥接提示里的【会话令牌】';
    log('[probe] talk credential=' + (token ? 'token' : 'missing') + ' key=' + key);
    const wake = mainTalk
      ? '【唤醒】' + key + '\n原因：' + String(choice.label ?? choice.id) +
        '\n你可以调用工具查看未读消息、人设、状态，自行决定是否发言。\n'
      : '';
    const nowLife = modules.life.at();
    const voiceGuide = Number.isFinite(nowLife?.minute)
      ? (nowLife.minute >= 7*60 && nowLife.minute < 9*60 ? '现在是早上，可以顺口报个早安'
        : nowLife.minute >= 22*60 ? '现在是晚上，可以顺口道个晚安'
          : '现在不是特定时段，随机找一个自然话题')
      : '随机找一个自然话题';
    const regularWake = ''; // 主动交流改由桥接唤醒，不再拼第二套 wake 前缀
    const actionText = special + (isVoice
      ? voiceGuide + '；用 companion_send_voice 发一条 1~2 句的语音' +
        (audienceGroup ? '，key 参数用 ' + key : '') +
        '；不要解释系统、不要群发；发完以工具回执为准。'
      : '结合当前日程和最近一次对话，用 qq_send_message 发 1~2 条自然的话；' +
        '涉及吃饭、睡觉、出门、约定等日程，先查当天日程再说话；已经记过就别反复问，查不到也别追问，换个话题。' +
        credential + '。' +
        '不要解释系统、不要群发、不要刷屏；发完以工具回执为准。');
    if (mainTalk) {
      bridgeTalk = { job,choice,delta:candidateDelta(job,choice),key,at:Date.now(),
        expiresAt:Date.now()+15*60*1000 };
      const woke = await bridgeWakeAction(key, String(choice.id ?? 'talk'), actionText);
      if (woke) {
        track(job.id,{choice:choice.id,status:'reserved',result:'桥接唤醒已发出',
          nextAt:Date.now()+options.periodMs});
        settle(job,{outcome:'choice',choice,summary,skipDelta:true});
        log('[probe] talk wake issued audience=' + talk.audience + ' choice=' + choice.id + ' key=' + key);
        return;
      }
      bridgeTalk = null;
      log('[probe] bridge wake failed, fallback followup');
    }
    const prompt = (regularWake || wake) + actionText;
    try {
      track(job.id,{choice:choice.id,status:'reserved',result:'等待主会话主动搭话',
        nextAt:Date.now()+options.periodMs});
      settle(job,{outcome:'choice',choice,summary,keepLease:true,skipDelta:true});
      followup(agent,{
        kind:'action',askId:job.id,receiptId,controller,signal:controller.signal,
        generation:clock.generation,choice:choice.id,label:talk.label,lease:job.lease,
        text:prompt,targetType:'',delta:candidateDelta(job,choice),audience,
        talk:true,completed:isVoice ? '主动语音已发出'
          : choice.id === 'snack.buy' ? '买零食已告诉主人'
          : '主动搭话已发出',tone:job.tone,eventId:event?.id,
        actionSessionId:target !== sessionId ? target : undefined,
      },prompt);
      log('[probe] talk action issued audience=' + talk.audience + ' choice=' + choice.id +
        ' session=' + (agent.session?.id ?? '-'));
    } catch (error) {
      report('probe.talk',error);
      if (pending?.lease === job.lease) finishJob(pending,'followup_failed');
    }
  }

  async function act(job, choice) {
    // 兜底：创作类动作永远走探针直连，不开主会话动作回合（end() 已提前 return，
    // 这里只是保证任何新调用点都不会再把创作动作交出去）。
    if (creativeKindOf(choice?.id)) {
      log('[probe] action skipped choice=' + choice.id + ' reason=creative_direct');
      return;
    }
    const controller = new AbortController();
    let handedOff = false;
    try {
      let actionTarget = actionReady() ? actionSessionId : sessionId;
      let agent = ctx.agents.get(actionTarget);
      if (!agent && actionTarget !== sessionId) {
        agent = await resumeAgent(actionTarget, 'action');
        if (!agent) {
          log('[probe] action session missing, fallback main');
          actionTarget = sessionId;
          agent = ctx.agents.get(sessionId);
        }
      }
      if (!agent) return;
      const signal = AbortSignal.any([lifetime.signal, job.lease, AbortSignal.timeout(options.timeoutMs)]);
      await bounded(agent.whenIdle(), signal);
      signal.throwIfAborted();
      if (!isIdle(agent) || ctx.agents.get(actionTarget) !== agent || job.generation !== clock.generation) return;
      const fresh = modules.life.at();
      const now = Date.now();
      const action = available(fresh,now).find(item => item.id === choice.id);
      if (!action || job.life.current?.start !== fresh.current?.start || job.life.date !== fresh.date) return;
      const selectedGoal = job.game ? job.candidates.find(candidate => candidate.id === choice.id)?.goal : undefined;
      const goal = selectedGoal && writes?.gameGoals(fresh).find(candidate =>
        candidate.key === selectedGoal.key && candidate.title === selectedGoal.title &&
        candidate.deadline === selectedGoal.deadline && candidate.description === selectedGoal.description);
      if (selectedGoal && !goal) return;
      if (goal?.command?.target === 'plan') {
        const patch = goal.command.patch ?? {};
        const record = patch.value ?? patch;
        if (patch.type === 'record' && record.planId && record.date)
          job.planScope = { planId:String(record.planId), date:String(record.date) };
      }
      const payload = action.kind ? {
        prompt:'内部创作：用 companion_create 提交 ' + action.label + '。'
          + (action.kind === 'song' ? '请写完整原创歌词，附歌名和曲风，按私人音色生成。'
            : '按当前日程取材，参考图会由系统选取。'),
        text:modules.life.schedule(fresh),
      } : action.prepare(modules,fresh,now,goal);
      const receiptId = job.id + '/action';
      // 自主创作预留已停用；create.image / sing.* 在 end() 里直接走 creation.run，
      // 不会走到这个动作回合。这里保留旧分支只为兼容非创作类 action.kind（当前没有）。
      handedOff = true;
      const actionJob = {
        kind:'action', askId:job.id, receiptId, controller, signal:controller.signal,
        generation:clock.generation, choice:choice.id, label:action.label, lease:job.lease,
        text:[payload.text ?? payload.prompt,goal ? '对应事项 '+goal.title : ''].filter(Boolean).join('\n'),
        goal,
        completed:payload.completed,targetType:action.targetType,creativeKind:action.kind,
        actionSessionId:actionTarget !== sessionId ? actionTarget : undefined,
        gameId:job.game ? job.id : undefined,
        delta:candidateDelta(job,choice),tone:job.tone,life:job.life,planScope:job.planScope,
      };
      let prompt = payload.prompt;
      if (actionTarget !== sessionId) {
        const tools = probeActionTools(choice.id,action.targetType)?.tools ?? [];
        prompt = [actionFrame(actionJob,tools),prompt].filter(Boolean).join('\n\n');
      }
      followup(agent, actionJob, prompt);
    } catch (error) {
      if (!lifetime.signal.aborted && !job.lease.aborted) report('probe.action', error);
    } finally {
      if (job.game && !handedOff) track(job.id,{status:'cancelled',result:'主会话或行动条件已变化',settledAction:[0,0]});
      if (pending?.lease !== job.lease) {
        // 这一轮没有交接到动作回合，租约在这里结束：重新锚定并恢复计时。
        clock.finish(job.lease, 1);
        clock.resume();
      }
    }
  }
  function preStep(agent, turn, step, decision) {
    if (decision.kind !== 'enter') return decision;
    if (owner?.turn !== turn || owner.sessionId !== agent.session?.id)
      return isGameSession(agent.session?.id) ? {kind:'reject',reason:'游戏会话只接受魂核心跳'} : decision;
    const { job, kind } = owner;
    const external = decision.messages.some(m => m.source?.kind === 'user');
    if (external) {
      if (kind === 'probe') settle(job, { outcome:'invalid', reason:'human', summary:'真人来信，作废本次空闲选择', keepDue:true });
      else finishJob(job, 'aborted');
      clearOwner();
      return { ...decision, messages:decision.messages.filter(m => m.id !== job.wakeId && m.id !== job.id) };
    }
    const stale = kind === 'probe'
      ? pendingProbe !== job || job.generation !== clock.generation
      : pending !== job || job.signal?.aborted || job.generation !== clock.generation;
    if (stale) return { kind:'reject', reason:'探针回合已结束' };
    const definitions = agent.ctx.tools.definitions(agent);
    // 动作回合工具全开，只保留步数上限；游戏决策回合仍必须没有工具。
    const maxSteps = Number.isSafeInteger(options.actionMaxSteps) && options.actionMaxSteps > 0
      ? options.actionMaxSteps : 8;
    if (kind === 'action') {
      if (step > maxSteps) {
        report('probe.admission', new Error('探针行动回合超出步数'));
        return { kind:'reject', reason:'探针行动回合已结束或超出步数' };
      }
    } else if (step > 1 || definitions.length) {
      report('probe.admission', new Error('探针决策回合存在未隔离的会话工具'));
      return { kind:'reject', reason:'探针决策回合已结束或存在未隔离的会话工具' };
    }
    return decision;
  }
  // tick 的静默早退同样要留痕：重启后 probe.log 里没有 snapshot 行时，必须先分清
  // 「tick 根本没走到 takeSnapshot」（agent 未创建/在忙/未到点/有 pending）和
  // 「走到了但 state-core 拿不到实例」。同一原因只打一次，避免 15s 轮询刷屏。
  let lastTickSkip = '';
  function tickSkip(reason) {
    const line = '[probe] tick skipped reason=' + reason;
    if (line === lastTickSkip) return;
    lastTickSkip = line;
    log(line);
  }
  // 主会话答应“等会儿拍”时会把任务排进 creation defer 队列；到点由这里自动执行。
  let deferredRunning = false;
  function runDeferredQueue() {
    if (deferredRunning || !creation?.dueDeferred || !creation?.runDeferred) return;
    let due;
    try { due = creation.dueDeferred(Date.now())[0]; } catch (error) { report('probe.defer', error); return; }
    if (!due) return;
    deferredRunning = true;
    void creation.runDeferred(due.id).then(result => {
      const kind = due.input?.kind === 'song' ? 'song' : 'image';
      if (result?.ok && result.delivery?.status === 'submitted' && typeof config.sendCaption === 'function') {
        const caption = creativeCaption(kind, modules.life.at());
        void Promise.resolve(config.sendCaption(caption)).catch(error => report('probe.creation-caption', error));
      }
      if (!result?.ok) creativeNote = {at:Date.now(),text:failureNote(kind,result ?? {stage:'deferred'})};
      try {
        activity?.append?.({id:'defer/'+due.id,kind:'action',at:Date.now(),choice:'deferred.'+kind,
          outcome:result?.ok ? 'completed' : 'failed',
          summary:result?.ok ? '定时创作已完成' : '定时创作失败：' + safeText(result?.error ?? '未知原因',60)});
      } catch (error) { report('probe.defer-receipt', error); }
      log('[probe] deferred done id=' + due.id + ' kind=' + kind + ' ok=' + !!result?.ok);
    }).catch(error => report('probe.defer', error))
      .finally(() => { deferredRunning = false; });
  }
  async function tick() {
    if (options.enabled === false) return tickSkip('disabled');
    if (lifetime.signal.aborted) return tickSkip('aborted');
    runDeferredQueue();
    if (pendingProbe) return tickSkip('pending-probe');
    if (pending) return tickSkip('pending');
    if (Date.now() >= orphanCheckAt) reconcile();
    if (checking) return tickSkip('checking');
    checkBinding();
    // 主会话 agent 可能因 DSH 懒加载还没创建：主动 resume 一次，避免永远 agent-missing。
    let agent = ctx.agents.get(sessionId);
    if (!agent) agent = await resumeAgent(sessionId, 'main');
    checkBinding();
    if (bindingMismatch) return tickSkip('binding-mismatch');
    // 先补查刚提交的创作任务，确保失败原因能进这一轮注入块。
    refreshCreativeNote();
    function advanceGame(at) {
      if (split()) game.advance(at,ts => alignLife(modules.life.at(new Date(ts)), lastSnapshot),id => {
        try { return creation?.status(id); } catch { return null; }
      });
    }
    if (!agent) { advanceGame(Date.now()); return tickSkip('agent-missing'); }   // 2026-12-04 修：agent 未创建（DSH 懒加载）不等于"她在忙"，不要重置空闲计时
    if (!isIdle(agent)) { cancelRest('主会话已唤醒'); advanceGame(Date.now()); clock.pause(); return tickSkip('agent-busy'); }   // busy => pause timer, do not reset
    // 兜底：窗口激活插入了一条消息但没真的开回合时，agent 会回到 idle；
    // 此时如果没有 pending，暂停点必须释放，否则探针会永远停在 paused。
    if (clock.paused && !pendingProbe && !pending) clock.resume();
    checking = true;
    const deadline = AbortSignal.timeout(options.timeoutMs);
    const waitSignal = AbortSignal.any([deadline,lifetime.signal]);
    let lease;
    try {
      const generation = clock.generation;
      await bounded(agent.whenIdle(), waitSignal);
      if (generation !== clock.generation || !isIdle(agent)) return tickSkip('idle-changed');
      if (rest && rest.generation === generation && rest.at <= Date.now()) {
        const finished = rest;
        const when = new Date(finished.at);
        if (!finished.reward) {
          const state = modules.life.at(when);
          finished.before = gamePoints(state);
          finished.reward = writes.restReward(state,finished.at,healthLimits(),finished.periods ?? 1).reward;
        }
        const id = operationKey('rest.completed',finished.id);
        writes.applyEvent({eventId:id,kind:'rest.completed',occurredAt:finished.at,facts:{reward:finished.reward},
          source:{moduleId:'probe',operationId:finished.id,stage:'committed'}});
        if (finished.gameId) {
          const after = gamePoints(modules.life.at(when));
          track(finished.gameId,{status:'done',result:'休息已完成',
            settledAction:[after.mood-finished.before.mood,after.energy-finished.before.energy]});
        }
        rest = null;
      }
      advanceGame(Date.now());
      clock.observeIdle(generation);
      // Only explicitly marked appointments are hard wakes. The durable
      // reservation prevents a restart from repeating an uncertain delivery.
      const current = modules.life.at();
      const due = modules.life.due(current);
      if (writes) due.push(...writes.due(current));
      const reserved = new Set(due.length ? activity.list().map(event => event.id) : []);
      const reminder = due.find(row => !reserved.has(row.id));
      if (reminder) {
        activity.append({ id:reminder.id, at:Date.now(), kind:'reminder' });
        const controller = new AbortController();
        followup(agent, {
          kind:'reminder', receiptId:reminder.id + '/action', controller, signal:controller.signal,
          generation, choice:'appointment', label:'到期约定', text:reminder.text, completed:'已查看到期约定',
        }, '内部日程：查看即将到期的约定。');
        return;
      }
      let chooser = split() ? (gameSessionId() ? ctx.agents.get(gameSessionId()) : null) : agent;
      // 游戏会话同样可能是懒加载；绑定 ID 存在但 agent 未创建时主动 resume。
      if (split() && gameSessionId() && !chooser) chooser = await resumeAgent(gameSessionId(), 'game');
      if (!chooser || !isIdle(chooser) || chooser.session?.id !== gameSessionId()) return tickSkip('chooser-not-ready');
      lease = clock.begin();
      if (!lease) return tickSkip('not-due');
      const now = Date.now();
      // 本轮注入块取一次 state-core 快照；拿不到就回退到既有 life.at()（日志见 takeSnapshot）。
      const snapshot = takeSnapshot(chooser.session?.id, now);
      const rawLife = modules.life.at(new Date(now));
      const life = alignLife(rawLife, snapshot);
      const blockLife = life;
      const menu = available(life,now);
      log('[probe] tick due idleMs=' + (now - lastActivityAt) + ' candidates=' + menu.length);
      if (!menu.length) return tickSkip('no-candidates');
      const history = activity.list();
      if (history.filter(row => row.kind === 'ask' && row.at > now-3600000).length >= 3) return tickSkip('ask-quota');
      const last = activity.last(now);
      const past = history.filter(row => row.kind === 'result' && row.choice).slice(-2);
      const labeled = menu.map(action => past.length === 2 && past.every(row => row.choice === action.id)
        ? {...action,label:action.label + '（最近常做）'} : action);
      let recent = '';
      try { recent = modules.whale.recent(now).map(row => row.text).join('；'); }
      catch (error) { report('probe.memory', error); }
      let pendingItems = '';
      try { pendingItems = writes?.pending(life.date) ?? ''; }
      catch (error) { report('probe.pending',error); }
      const runId = randomUUID();
      let round;
      if (split()) {
        const nextAt = now+options.periodMs;
        // 未来点也要走 state-core 快照（含 feedback/pressure/修正），否则会出现
        // 「现在 56、预计 88」的两套数。取完 future 后把 lastSnapshot 还原为当前，
        // 供 advanceGame 的历史 after 对齐。
        const futureSnapshot = takeSnapshot(chooser.session?.id, nextAt);
        const future = alignLife(modules.life.at(new Date(nextAt)), futureSnapshot);
        lastSnapshot = snapshot;
        const limits = healthLimits();
        // 自主创作设置已停用，不再把创作模块的「自主不可用」原因混进受限行动。
        const blocked = [];
        const records = history.filter(row => row.kind === 'action');
        const goals = writes?.gameGoals(life,future).slice(0,3) ?? [];
        const goal = goals.find(item => item.writable && !records.some(row =>
          row.goalKey === item.key && row.at > now-90*60_000));
        if (goals.some(item => item.writable) && !goal && labeled.some(action => action.id === 'plan.complete')) {
          blocked.push({label:goalProbeAction.label,reason:'近期已核对这些事项',
            until:'核对后 90 分钟'});
        }
        const ready = labeled.filter(action => {
          const last = records.findLast(row => row.choice === action.id && row.outcome === 'completed');
          if (action.id === 'plan.arrange' && (goals.length || last && gameTime(last.at,life.zone).slice(0,10) === life.date)) {
            blocked.push({label:action.label,reason:goals.length ? '已有待推进事项' : '今日已经新增过自主计划',
              until:goals.length ? '已有事项结束后' : '次日 00:00'});
            return false;
          }
          if (['memory.diary','schedule.view'].includes(action.id) && last?.at > now-2*3_600_000) {
            blocked.push({label:action.label,reason:'两小时内已经完成过',until:gameTime(last.at+2*3_600_000,life.zone)});
            return false;
          }
          return true;
        });
        const reward = writes?.restReward(future,nextAt,limits).delta;
        const event = activeEvent(life);
        // 数值经济：当日用量与上一格时刻来自游戏回合回执；CD 状态取 pressure 的 contact 流。
        const usage = game.economy(life.date, { at:now, zone:life.zone });
        const economy = economySnapshot({life,at:now,used:usage.used,slotUsed:usage.slotUsed,
        hourUsed:usage.hourUsed,slotLabel:usage.slotLabel,lastAt:usage.lastAt,
          contacts:pressure?.settings().contacts ?? {},recovery:limits.recovery,zone:life.zone,
          exclude:creation?.blockedActions?.() ?? []});
        const menu = gameOptions(ready,life,options.periodMs,writes ? restMinimum : Infinity,
          {blocked,reward,goal,economy,event});
        round = {id:runId,at:now,nextAt,life,future,...menu,economy,event,
          goals,limits,history:game.history(),pending:game.pending()};
      }
      let block = round ? formatGameRound({...round,life:blockLife}) : buildBlock(options, labeled, {
        schedule:life.date + ' ' + life.time + ' ' + (life.current?.activity ?? '自由时间') + '，剩余' + life.remaining + '分钟',
        mood:modules.life.mood(life), previous:last, recent,pendingItems,
        // 数值来源从 life.at() 切到 state-core 快照；拿不到快照时保持原来源。
        energy:snapshot ? snapshot.energy : life.energy,
        moodValence:snapshot ? snapshot.mood/50-1 : life.mood?.valence,
        lastMessageAt:lastHumanAt,
        privateMessages:groupChat ? [] : chat, groupMessages:groupChat ? chat : [], now,
      });
      // 只加一行对照，不改块排版；游戏模板的状态行是「心情 …（状态）」+ 三档图例。
      // 普通块的状态行以「状态 」开头。
      if (snapshot) block = withStateCore(block, snapshot, round ? '心情：<40' : '状态 ');
      // 上一轮创作没提交/没生成/没发出去的原因，只在下一轮块里提示一次。
      block = withCreativeNote(block);
      const blockLen = typeof block === 'string' ? chars(block) : 0;
      const sessionMatch = chooser.session?.id === gameSessionId();
      log('[probe] block len=' + blockLen + ' sessionMatch=' + sessionMatch);
      const wake = message('user',wakeText + '\n\n' + block);
      const candidates = round?.actions ?? labeled;
      activity.append({ id:runId, kind:'ask', at:now, expiresAt:now + options.replyTimeoutMs,
        candidates:candidates.map(action => action.id) });
      if (round) game.prepare(round);
      const job = { id:runId, lease, generation, candidates, life, block, budget:options.maxChars,game:!!round,
        wakeId:wake.id, turn:null, text:'', timer:null,
        tone:toneDirective(snapshot?.mood ?? Math.round((life.mood?.valence ?? 0) * 50 + 50),
          snapshot?.energy ?? life.energy),
        event:round?.event ?? null,
        turnStartTimer:null, expiresAt:now + options.replyTimeoutMs };
      pendingProbe = job;
      job.timer = setTimeout(() => {
        settle(job, { outcome:'invalid', reason:'interrupted', summary:'空闲选择超时，未收到完整回合' });
      }, options.replyTimeoutMs);
      job.timer.unref?.();
      // Never issue a turn for a block the model cannot see: that would leave
      // an orphan ask and burn a round on an empty prompt. Pair it immediately.
      if (!blockLen) {
        log('[probe] block empty action=empty_block');
        settle(job, { outcome:'invalid', reason:'empty_block', summary:'空闲选择块为空，未发起回合' });
        return;
      }
      job.turnStartTimer = setTimeout(() => {
        if (pendingProbe !== job || job.turn !== null) return;
        log('[probe] followup_no_turn turn=? afterMs=' + turnStartMs);
        report('probe.no-turn', new Error('followup 后 ' + turnStartMs + 'ms 没有拿到 turn/start'));
      }, turnStartMs);
      job.turnStartTimer.unref?.();
      chooser.followup(wake);
      log('[probe] followup issued turn=?');
    } catch (error) {
      if (pendingProbe) settle(pendingProbe, { outcome:'invalid', reason:'error', summary:'空闲选择未完成' });
      if (!lifetime.signal.aborted && !lease?.aborted) report('probe', error);
    } finally {
      if (lease && !pendingProbe && !pending) clock.finish(lease);
      checking = false;
    }
  }
  let timer;
  function startPolling() {
    clearInterval(timer);
    if (options.enabled === false) return;
    timer = setInterval(() => { void tick().catch(e => report('probe.poll',e)); },options.pollMs);
    timer.unref?.();
  }
  startPolling();
  ctx.effect(() => () => {
    clearInterval(timer);
    lifetime.abort();
    if (pendingProbe) settle(pendingProbe, { outcome:'invalid', reason:'shutdown', summary:'插件卸载，未完成空闲选择' });
    if (pending) finishJob(pending, 'shutdown');
    clearOwner();
    applied.clear();
    clock.activity();
    log('[probe] unload');
  });
  return { claim, end, start, reply, preStep, writeGrant, creationGrant, isGameSession,
    observed,
    // 这一回合是不是探针自己拉起的（决策/动作回合）。创作授权靠它把“探针回合”
    // 和“普通用户对话”分开：探针回合没有 grant 就只能返回 null。
    probeTurn:(turn,sid = sessionId) => turn != null && owner?.turn === turn && owner.sessionId === sid,
    isGameSession,
    isActionSession,
    actionSessionId,
    actionWriteGrant,
    actionCreationGrant,
    takeActionReceipt,
    // 诊断只读接口：暂停期间 status() 只报 busy，脚本/测试要能看到冻结的剩余时间。
    remaining:() => clock.remaining(),
    block:(sid = sessionId) => sid === gameSessionId() ? probeHandbook : '',
    saved(action,result) { if (pending?.receiptId === action) pending.saved = result; },
    failed(action,error) { if (pending?.receiptId === action) pending.failure = error; },
    // 主动搭话不是 companion_update 保存，没有 saved 回执；qq_send_message 成功后
    // 由宿主把 pending.sent 置真，finishJob 才算完成并结算 delta。
    sent(text, key = '') {
      if (bridgeTalk && Date.now() <= bridgeTalk.expiresAt &&
          (!key || key === bridgeTalk.key || key === (config.conversationKey ?? ''))) {
        const talk = bridgeTalk;
        bridgeTalk = null;
        applyActionDelta(talk.job,talk.delta,Date.now(),talk.choice.id);
        track(talk.job.id,{choice:talk.choice.id,status:'done',result:'主动交流已发出',
          settledAction:[Number(talk.delta?.mood) || 0, Number(talk.delta?.energy) || 0],
          nextAt:Date.now()+options.periodMs});
        try {
          activity.append({id:(talk.job.receiptId ?? talk.job.id) + '/talk', kind:'action',
            askId:talk.job.id, at:Date.now(), choice:talk.choice.id, outcome:'sent', audience:talk.job.audience,
            summary:'主动交流已发出：' + (talk.job.label ?? '') +
              (text ? '：' + String(text).replace(/\s+/g, ' ').slice(0, 300) : '')});
        } catch (error) { report('probe.talk-receipt', error); }
        log('[probe] bridge talk sent choice=' + talk.choice.id + ' key=' + (key || '-'));
      }
      if (owner?.kind === 'action' && pending?.talk && !pending.sent) {
        pending.sent = true;
        pending.sentText = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
        if (pressure && pending.audience && pending.audience !== 'self')
          pressure.contact(pending.audience,Date.now());
        if (pending.eventId) markEventTold(pending.eventId);
        try {
          const voice = String(pending.choice ?? '').startsWith('voice.');
          activity.append({id:(pending.receiptId ?? pending.id) + '/talk', kind:'action', askId:pending.askId,
            at:Date.now(), choice:pending.choice, outcome:'sent', audience:pending.audience,
            summary:(voice ? '主动语音已发出：' : '主动搭话已发出：') + (pending.label ?? '') +
              '（' + (pending.audience === 'group' ? '群' : '主人') + '）' +
              (pending.sentText ? '：' + pending.sentText : '')});
        } catch (error) { report('probe.talk-receipt', error); }
        log('[probe] talk sent choice=' + (pending.choice ?? '-') +
          (pending.sentText ? ' text=' + pending.sentText : ''));
      }
    },
    notified() {
      if (owner?.kind === 'action' && pending) pending.notified = true;
    },
    configure(values) {
      const checked = probeOptions(values);
      validateGameBinding(checked);
      options = checked;
      if (split() && gameSessionId()) gameSessions.add(gameSessionId());
      cancelRest('探针设置更新');
      clock.configure(options);
      if (pendingProbe) settle(pendingProbe, { outcome:'invalid', reason:'settings', summary:'探针设置更新，本轮结束' });
      if (pending) finishJob(pending, 'settings');
      clearOwner();
      startPolling();
    },
    status() {
      const agent = ctx.agents.get(sessionId);
      const remainingMs = clock.remaining();
      const phase = options.enabled === false ? 'disabled' : !agent ? 'unavailable'
        : split() && !gameSessionId() ? 'game_unbound' : split() && !ctx.agents.get(gameSessionId()) ? 'game_unavailable'
        : pendingProbe ? 'choosing' : pending ? 'waiting_result' : !isIdle(agent) ? 'busy'
          : remainingMs === null ? 'waiting_idle' : 'countdown';
      return { phase, remainingMs:phase === 'countdown' ? remainingMs : null };
    },
    // 面板自检：不启动新回合，只报告各分支当前看到的状态；resume 是否在飞行、
    // 上次跳过原因、时钟是否暂停，都直接回显。
    diagnose() {
      const main = ctx.agents.get(sessionId);
      const gameId = split() ? gameSessionId() : '';
      const gameAgent = gameId ? ctx.agents.get(gameId) : null;
      const actionAgent = actionReady() ? ctx.agents.get(actionSessionId) : null;
      return {
        configured:sessionId,
        actual:main?.session?.id ?? null,
        bindingMismatch,
        main:{ live:!!main, status:main?.status ?? null, idle:main ? isIdle(main) : false },
        game:{ split:split(), configured:gameId || null, live:!!gameAgent,
          status:gameAgent?.status ?? null, idle:gameAgent ? isIdle(gameAgent) : false },
        action:{ enabled:actionReady(), configured:actionEnabled ? actionSessionId : null,
          live:!!actionAgent, status:actionAgent?.status ?? null, idle:actionAgent ? isIdle(actionAgent) : false },
        clock:{ remaining:clock.remaining(), paused:clock.paused, generation:clock.generation },
        pending:{ probe:!!pendingProbe, action:!!pending },
        owner:{ turn:owner?.turn ?? null, kind:owner?.kind ?? null, choice:owner?.job?.choice ?? null },
        lastSkip:lastTickSkip,
        lastResumeError,
        resumeInFlight:!!resumeInFlight,
      };
    },
    ownsTurn:(turn,id,sid = sessionId) => owner?.turn === turn && owner.sessionId === sid && owner.messageId === id };
}
