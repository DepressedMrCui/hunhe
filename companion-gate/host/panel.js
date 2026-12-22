import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { probeMultipliers, probeOptions } from '../core/probe-policy.js';
import { memoryDefaults, openWhale } from '../providers/whale.js';
import { associationMax, parseAssociationRules } from '../providers/memory-association.js';
import { createMemoryManager } from '../providers/memory-graph.js';
import { openLife } from '../providers/life.js';
import { writeStateCorrection } from '../core/state-core.js';
import { explainCapabilities } from '../core/capability-router.js';
import { loadCapabilities } from '../core/capability-registry.js';
import { openScheduleWizard } from './schedule-wizard.js';
import { listTonePacks, loadTonePack, saveTonePackCell, getAllStageGrids } from '../features/state-tone.js';

const prefix = '/dsh-companion';
const stylesheet = new URL('../client/panel.css', import.meta.url);
const requestLimit = 2 * 1024 * 1024;
const dictionary = value => value && typeof value === 'object' && !Array.isArray(value);
const int = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const probeKeys = ['enabled', 'graceMs', 'periodMs', 'pollMs', 'timeoutMs', 'replyTimeoutMs', 'turnStartMs',
  'groupActiveMs', 'maxChars', 'restPeriods', 'identity', 'identityEnabled', 'caps','gameMode','gameSessionId',
  'actionSessionId','actionPersonaFile','talkGroup','multipliers'];
const pick = (value, keys) => Object.fromEntries(keys.filter(key => key in value).map(key => [key,value[key]]));

function requestError(message, status = 400) { return Object.assign(new Error(message), { status }); }

export function createPanelStore(config) {
  const hash = createHash('sha256').update(JSON.stringify([config.roleId, config.testSessionId, config.conversationKey])).digest('hex');
  const folder = config.settingsDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'companion-gate-test', 'settings');
  const file = join(folder, hash + '.json');
  let snapshot = { revisions:{}, pages:{} };
  try {
    snapshot = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (config.testSessionId) {
      const seedHash = createHash('sha256').update(JSON.stringify([config.roleId, '', config.conversationKey])).digest('hex');
      try {
        snapshot = JSON.parse(readFileSync(join(folder, seedHash + '.json'), 'utf8'));
      } catch (seedError) { if (seedError.code !== 'ENOENT') throw seedError; }
    }
  }
  if (!dictionary(snapshot.revisions) || !dictionary(snapshot.pages) ||
      !Object.values(snapshot.revisions).every(revision => int(revision, 0, Number.MAX_SAFE_INTEGER - 1)))
    throw new Error('魂核设置格式无效');

  function effective(pages = snapshot.pages) {
    const { memoryDir, ...memory } = pages.memory ?? {};
    const mergedProbe = { enabled:false, ...config.probe, ...pages.probe };
    if (!mergedProbe.gameSessionId && config.probe?.gameSessionId) mergedProbe.gameSessionId = config.probe.gameSessionId;
    if (!mergedProbe.actionSessionId && config.probe?.actionSessionId) mergedProbe.actionSessionId = config.probe.actionSessionId;
    return { ...config,
      probe:mergedProbe,
      memory:{ ...memoryDefaults, ...config.memory, ...memory },
      memoryDir:memoryDir === undefined ? config.memoryDir : (memoryDir || undefined),
      lifeConfig:pages.life ?? config.lifeConfig,
      voice:{ ...config.voice, ...(pages.voice ?? {}) },
      // v1 只观测：默认关闭注入开关，仍会在主会话写能力路由日志。
      capabilities:{ enabled:false, ...config.capabilities, ...(pages.capabilities ?? {}) },
    };
  }

  return {
    effective,
    // 每次结算时由 openLife/openWrites/openPressure 调用；读到的是面板刚保存的
    // probe 页（含 multipliers），所以不用重启进程即可改变加/扣分强度。
    multipliers: () => probeMultipliers({...config.probe, ...snapshot.pages.probe}),
    revision: page => snapshot.revisions[page] ?? 0,
    update(page, expectedRevision, value, activate) {
      if (expectedRevision !== (snapshot.revisions[page] ?? 0)) throw requestError('设置已变化，请刷新后重新编辑。', 409);
      const pages = { ...snapshot.pages, [page]:value };
      const next = effective(pages);
      const revision = expectedRevision + 1;
      const revisions = { ...snapshot.revisions, [page]:revision };
      const draft = file + '.' + randomUUID() + '.tmp';
      mkdirSync(folder, { recursive:true });
      try {
        writeFileSync(draft, JSON.stringify({revisions, pages}, null, 2), {flag:'wx'});
        renameSync(draft,file);
      } finally {
        try { unlinkSync(draft); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      snapshot = { revisions, pages };
      if (config.testSessionId) {
        try {
          const seedHash = createHash('sha256').update(JSON.stringify([config.roleId, '', config.conversationKey])).digest('hex');
          const seedFile = join(folder, seedHash + '.json');
          const seedDraft = seedFile + '.' + randomUUID() + '.tmp';
          writeFileSync(seedDraft, JSON.stringify({revisions, pages}, null, 2), {flag:'wx'});
          renameSync(seedDraft, seedFile);
        } catch { /* best-effort seed mirror */ }
      }
      activate(next, page);
      return revision;
    },
  };
}

function probeSettings(value,config) {
  if (!dictionary(value) || typeof value.enabled !== 'boolean') throw requestError('请填写探针开关及参数');
  const values = pick(value, probeKeys);
  if (typeof values.restPeriods === 'string') {
    values.restPeriods = values.restPeriods.split(/[,，]/u).map(part => Number(part.trim()));
  }
  const checked = probeOptions(values);
  if (checked.gameMode !== false && checked.gameSessionId && checked.gameSessionId === config.testSessionId)
    throw requestError('游戏会话必须与主会话分开');
  if (checked.actionSessionId && checked.actionSessionId === config.testSessionId)
    throw requestError('行动会话必须与主会话分开');
  if (checked.actionSessionId && checked.gameSessionId && checked.actionSessionId === checked.gameSessionId)
    throw requestError('行动会话必须与游戏会话分开');
  if (checked.actionSessionId && !checked.actionPersonaFile)
    throw requestError('行动会话必须填写人格文件路径');
  if (checked.pollMs < 200 || checked.periodMs < 1000 || checked.maxChars > 12000 ||
      typeof checked.identity === 'string' && checked.identity.length > 2000) throw requestError('请检查周期、轮询间隔与提示预算');
  return pick(checked, probeKeys);
}

function memorySettings(value, config) {
  if (!dictionary(value) || typeof value.enabled !== 'boolean' ||
      !int(value.limit, 1, 10) || !int(value.diaryLimit, 0, 12) ||
      !int(value.days, 1, 90) || !int(value.graphHops, 0, 2)) throw requestError('请检查召回条数、日记窗口与图扩散设置');
  if (typeof value.memoryDir !== 'string') throw requestError('请选择记忆库来源');
  const memoryDir = value.memoryDir.trim();
  if (memoryDir && (!isAbsolute(memoryDir) || /^[/\\]{2}/u.test(memoryDir)))
    throw requestError('记忆库需要本机绝对目录，并包含当前角色和会话的 binding.json');
  const memory = { ...config.memory, ...pick(value, Object.keys(memoryDefaults)) };
  if (typeof memory.associationEnabled !== 'boolean' || !int(memory.associationLimit, 1, associationMax))
    throw requestError('请检查联想模式开关和条数');
  try { parseAssociationRules(memory.associationRules); }
  catch (error) { throw requestError(error.message); }
  openWhale({ ...config, memory, memoryDir:memoryDir || undefined }).info();
  return { ...memory, memoryDir };
}

function lifeSettings(value, config) {
  if (!dictionary(value) || typeof value.timeZone !== 'string' || !value.timeZone.trim() ||
      !dictionary(value.defaultDay) || !dictionary(value.dates) || Object.keys(value.dates).length > 366)
    throw requestError('请检查时区、默认日程与日期覆盖');
  // 写入校验要求整数点（心情/精力都是 0–100 整数点）。上一次保存过的历史小数条目
  // 原样保留时会就地容忍，改过或新建的必须整数。
  openLife({ ...config, lifeConfig:value, strictPoints:true, previousLifeConfig:config?.lifeConfig }).at();
  return pick(value, ['timeZone','defaultDay','dates','stories']);
}

function voiceSettings(value) {
  if (!dictionary(value) || typeof value.enabled !== 'boolean')
    throw requestError('请检查语音开关');
  if (value.spontaneous != null && typeof value.spontaneous !== 'boolean') throw requestError('请检查自主语音开关');
  const engine = String(value.engine ?? 'auto');
  if (!['auto','doubao','sapi','index-tts','voxd','rvc-next'].includes(engine))
    throw requestError('语音引擎不在支持范围内');
  if (!int(value.doubaoRate, -50, 100)) throw requestError('豆包语速需在 -50..100 之间');
  if (!int(value.maxChars, 1, 500)) throw requestError('单条语音字数需在 1..500 之间');
  for (const key of ['baseUrl','doubaoUrl'])
    if (value[key] != null && !/^https?:\/\/[^\s]+$/u.test(String(value[key])))
      throw requestError('服务地址必须是 http(s) 地址');
  return pick(value, ['enabled','spontaneous','engine','baseUrl','doubaoUrl','doubaoVoice','doubaoRate','maxChars','timeoutMs']);
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store',
    'x-content-type-options':'nosniff' });
  res.end(JSON.stringify(body));
}
async function body(req,limit = requestLimit) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw requestError('请求需要 JSON', 415);
  if (Number(req.headers['content-length']) > limit) throw requestError('请求内容超过大小限制', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw requestError('请求内容超过大小限制', 413);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function isSameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!req.headers.origin) return true;
  try { return new URL(req.headers.origin).host === req.headers.host; }
  catch { return false; }
}

const mediaExtensions = {png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',mp3:'audio/mpeg'};
// 素材/作品文件按落盘时的 mime 返回；旧数据缺 mime 时按扩展名兜底，避免图片被当成下载。
function mediaContentType(file) {
  const declared = typeof file.mime === 'string' ? file.mime.toLowerCase() : '';
  if (/^(?:image|audio)\/[a-z0-9.+-]+$/u.test(declared)) return declared;
  const name = String(file.downloadName ?? file.filename ?? file.path ?? '');
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return mediaExtensions[ext] ?? 'application/octet-stream';
}

export function panelHandler({ connection, store, getModules, status, activity, calendar, writes, creation, bond, pressure, voice, integration, biliQr, persona, activate, bound, memoryManager, desktopPet, stateCore, stateDir, stateSessionId, diagnostics, generateSchedule }) {
  const memory = memoryManager ?? createMemoryManager(() => getModules().whale);
  const coreFor = () => {
    const holder = stateCore?.();
    if (!holder) return null;
    return holder.forSession?.(stateSessionId) ?? (typeof holder.snapshot === 'function' ? holder : null);
  };
  const correctionDir = stateDir ?? store.effective().stateDir ??
    join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'companion-gate-test', 'state');
  const scheduleWizard = openScheduleWizard({
    stateDir:correctionDir, store, activate, lifeSettings,
    liveDate:() => getModules().life.at().date,
  });
  function readState() {
    const core = coreFor();
    if (!core || typeof core.snapshot !== 'function') throw requestError('状态核心未启用', 409);
    const snapshot = core.snapshot({ at:Date.now() });
    const life = getModules().life.at();
    return { bound, sessionId:stateSessionId, snapshot,
      raw:snapshot.raw ?? { mood:snapshot.mood - (snapshot.correction?.mood ?? 0),
        energy:snapshot.energy - (snapshot.correction?.energy ?? 0) },
      correction:snapshot.correction ?? null,
      life:{ date:life.date, time:life.time, current:life.current?.activity ?? '',
        next:life.next?.activity ?? '', energy:snapshot.energy, moodPoints:snapshot.mood,
        rawEnergy:Math.round(life.energy), rawMoodPoints:Math.round((life.mood.valence + 1) * 50) } };
  }
  function readHistory(hours = 24) {
    const core = coreFor();
    if (!core || typeof core.receipt !== 'function') throw requestError('状态核心未启用', 409);
    const to = Date.now();
    const from = to - Math.max(1, Math.min(72, Number(hours) || 24)) * 3_600_000;
    const dateOf = ms => new Date(ms).toISOString().slice(0, 10);
    const receipts = core.receipt({ from: dateOf(from - 86_400_000), to: dateOf(to) }) ?? [];
    const actions = activity?.list?.() ?? [];
    const asks = new Map();
    for (const row of actions) {
      const askId = row?.askId ?? (row?.kind === 'ask' ? row?.id : null);
      if (!askId) continue;
      const item = asks.get(askId) ?? { ask:null, result:null, action:null };
      if (row.kind === 'ask') item.ask = row;
      else if (row.kind === 'result') item.result = row;
      else if (row.kind === 'action') item.action = row;
      asks.set(askId, item);
    }
    const actionRows = [...asks.values()].map(({ask,result,action}) => {
      const at = Number(action?.at ?? result?.at ?? ask?.at);
      if (!Number.isFinite(at) || at < from || at > to) return null;
      const inFlight = !action && !result && Number(ask?.expiresAt) > to;
      const outcome = action?.outcome ?? result?.outcome ?? (inFlight ? 'pending' : 'unknown');
      const ok = outcome === 'completed' || outcome === 'choice' || outcome === 'checked' ||
        outcome === 'accepted' || outcome === 'sent' || outcome === 'pending';
      return { at, choice: action?.choice ?? result?.choice ?? null,
        summary: action?.summary ?? result?.summary ?? (inFlight ? '等待选择' : ''),
        outcome, ok, error: ok ? '' : String(action?.reason ?? result?.reason ?? outcome) };
    }).filter(Boolean).sort((a,b) => a.at-b.at);
    const used = new Set();
    const matchAction = at => {
      let best = null;
      for (let i=0;i<actionRows.length;i++) {
        if (used.has(i)) continue;
        const delta = Math.abs(actionRows[i].at - at);
        if (delta <= 120_000 && (!best || delta < best.delta)) best = { row:actionRows[i], index:i, delta };
      }
      if (best) used.add(best.index);
      return best?.row ?? null;
    };
    const rows = [];
    for (const receipt of receipts) {
      const at = Date.parse(receipt.at);
      if (!Number.isFinite(at) || at < from || at > to) continue;
      const action = matchAction(at);
      const before = receipt.before ?? null;
      const after = receipt.after ?? null;
      const delta = before && after
        ? { mood:Number(after.mood)-Number(before.mood), energy:Number(after.energy)-Number(before.energy) }
        : null;
      rows.push({ at, turnId:receipt.turnId ?? '', choice:action?.choice ?? null,
        summary:action?.summary ?? '自动结算', outcome:action?.outcome ?? 'settled',
        ok:action ? action.ok : true, error:action?.error ?? '',
        before, after, delta, applied:receipt.applied ?? [] });
    }
    for (let i=0;i<actionRows.length;i++) {
      if (used.has(i)) continue;
      const row = actionRows[i];
      rows.push({ at:row.at, turnId:'', choice:row.choice, summary:row.summary,
        outcome:row.outcome, ok:row.ok, error:row.error, before:null, after:null, delta:null, applied:[] });
    }
    rows.sort((a,b) => b.at-a.at);
    const snapshot = core.snapshot({ at:to });
    return { from:new Date(from).toISOString(), to:new Date(to).toISOString(),
      rows:rows.slice(0,300), snapshot:{ mood:snapshot.mood, energy:snapshot.energy,
        raw:snapshot.raw ?? null, correction:snapshot.correction ?? null } };
  }
  function applyState(input) {
    if (!dictionary(input)) throw requestError('状态修正请求无效');
    const core = coreFor();
    if (!core || typeof core.snapshot !== 'function') throw requestError('状态核心未启用', 409);
    const current = core.snapshot({ at:Date.now() });
    const raw = current.raw ?? { mood:current.mood, energy:current.energy };
    let target;
    if (input.clear === true) {
      target = { mood:raw.mood, energy:raw.energy };
    } else {
      const mode = input.mode === 'delta' ? 'delta' : 'absolute';
      const mood = mode === 'delta' ? current.mood + Number(input.mood ?? 0) : Number(input.mood);
      const energy = mode === 'delta' ? current.energy + Number(input.energy ?? 0) : Number(input.energy);
      if (!Number.isFinite(mood) || !Number.isFinite(energy) || mood < 0 || mood > 100 || energy < 0 || energy > 100)
        throw requestError('校正后的心情/精力必须是 0–100 的整数点');
      target = { mood:Math.round(mood), energy:Math.round(energy) };
    }
    const correction = {
      mood:Math.max(-100, Math.min(100, target.mood - raw.mood)),
      energy:Math.max(-100, Math.min(100, target.energy - raw.energy)),
      at:new Date().toISOString(),
      note:typeof input.note === 'string' && input.note.trim()
        ? input.note.trim().slice(0, 200)
        : '手动校正：目标 ' + target.mood + '/' + target.energy +
          '（写入时 raw ' + raw.mood + '/' + raw.energy + '）',
    };
    writeStateCorrection(correctionDir, correction);
    return { ...readState(), before:{ mood:current.mood, energy:current.energy }, target,
      appliedCorrection:correction };
  }
  const pages = {
    probe: {
      read() {
        const config = store.effective();
        const receipts = bound ? (activity?.list() ?? []).slice(-15).reverse() : [];
        return { values:pick(probeOptions(config.probe), probeKeys), roleId:config.roleId,
          sessionId:config.testSessionId, conversationKey:config.conversationKey, bound, status:status(),
          diagnostics:typeof diagnostics === 'function' ? diagnostics() : null, receipts };
      },
      validate:probeSettings,
    },
    memory: {
      read() {
        const { memory, memoryDir } = store.effective();
        let info = null, problem = '';
        try { info = getModules().whale.info(); }
        catch (error) { problem = error.code ? '无法读取该记忆库，请核对目录与文件' : error.message; }
        const all = writes && !memoryDir ? writes.memoryAll() : [];
        let entries = all.slice().sort((a,b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0,20);
        try {
          const graphEntries = getModules().memoryManager?.list?.({limit:20})?.items;
          if (Array.isArray(graphEntries) && graphEntries.length) entries = graphEntries;
        } catch { /* 识海不可读时退回旧本地列表 */ }
        return { values:{ ...memory, memoryDir:memoryDir ?? '' }, info, problem, bound,
          writable:!!(writes && !memoryDir), entries };
      },
      validate:memorySettings,
      preview(query) {
        if (typeof query !== 'string' || !query.trim() || [...query].length > 240) throw requestError('请输入 1–240 字的试查词');
        const { whale } = getModules();
        const now = Date.now();
        return whale.forChat(query,now,true);
      },
    },
    life: {
      read(date) {
        const { life } = getModules();
        const today = life.at();
        const core = coreFor();
        let snap = null;
        try { snap = core && typeof core.snapshot === 'function' ? core.snapshot({ at:Date.now() }) : null; }
        catch { snap = null; }
        return { values:life.settings(), today:{ date:today.date, time:today.time, current:today.current?.activity,
          next:today.next?.activity, remaining:today.remaining,
          energy:snap ? snap.energy : Math.round(today.energy),
          mood:today.mood.label,
          moodPoints:snap ? snap.mood : Math.round((today.mood.valence + 1)*50),
          offsets:today.offsets }, date:date || today.date, ...life.preview(date || today.date), bound };
      },
      validate:lifeSettings,
    },
    voice: {
      read() {
        const values = voice?.settings?.() ?? store.effective().voice ?? {};
        return { values, available:!!voice, direct:voice?.directInfo?.(), bound };
      },
      validate:voiceSettings,
      async preview(query) {
        if (!voice) throw requestError('当前会话未启用语音', 409);
        const text = String(query ?? '').trim();
        if (!text) throw requestError('请输入要试听的内容');
        if ([...text].length > (voice.settings?.().maxChars ?? 120))
          throw requestError('试听内容不能超过单条语音字数上限');
        let audio;
        try { audio = await voice.synthesize(text); }
        catch (error) { return { ok:false, error:String(error?.message ?? error) }; }
        const data = readFileSync(audio.path);
        return { ok:true, base64:data.toString('base64'), mime:'audio/wav',
          durationMs:audio.durationMs, engine:audio.engine };
      },
    },
  };
  return async (req,res) => {
    try {
      const path = new URL(req.url, 'http://localhost');
      if (path.pathname === prefix + '/panel.css' && req.method === 'GET') {
        res.writeHead(200, {'content-type':'text/css; charset=utf-8', 'cache-control':'no-cache', 'x-content-type-options':'nosniff'});
        return res.end(readFileSync(stylesheet));
      }
      const rejection = connection.requestRejection(req);
      if (rejection !== undefined && rejection !== null && rejection !== false)
        return json(res, typeof rejection === 'number' ? rejection : 403, {error:'当前 DSH 连接无权查看设置'});
      const loopback = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      // <img src> 带不了自定义请求头。creation/file 的 GET 只保留 DSH 登录 cookie（HttpOnly、
      // SameSite=Strict）+ 本机 + 同源检查；其它接口仍要求 X-Companion-UI，防跨站调用。
      const mediaFile = req.method === 'GET' && path.pathname === prefix + '/api/creation/file';
      if (!loopback || (req.headers['x-companion-ui'] !== '1' && !mediaFile))
        throw requestError('请从测试机本机的 DSH 页面访问',403);
      if (!isSameOrigin(req)) throw requestError('跨站请求已拒绝',403);
      if (path.pathname === prefix + '/api/capabilities') {
        if (req.method !== 'GET') throw requestError('请求方法不支持', 405);
        const text = path.searchParams.get('text') ?? '';
        if ([...text].length > 1000) throw requestError('文本不能超过 1000 字');
        const enabled = store.effective().capabilities?.enabled === true;
        return json(res, 200, { enabled, ...explainCapabilities(text, loadCapabilities()) });
      }
      const lifeRead = /^\/dsh-companion\/api\/life\/(day|month)$/u.exec(path.pathname);
      if (lifeRead) {
        // 只读：数值调测页的当日明细与本月总览，不改 life/settings。
        if (req.method !== 'GET') throw requestError('请求方法不支持', 405);
        const { life } = getModules();
        return json(res, 200, lifeRead[1] === 'month'
          ? life.month(path.searchParams.get('month') ?? '')
          : life.summary(path.searchParams.get('date') ?? ''));
      }
      if (path.pathname === prefix + '/api/schedule/wizard') {
        if (!bound) throw requestError('请先绑定测试会话和 QQ 对话',409);
        if (req.method === 'GET') return json(res,200,scheduleWizard.state());
        if (req.method === 'POST') return json(res,200,await scheduleWizard.action(await body(req)));
        throw requestError('请求方法不支持',405);
      }
      if (path.pathname === prefix + '/api/schedule/generate') {
        throw requestError('旧的一键生成已停用，请走“日程安排”的分阶段流程',409);
      }
      if (path.pathname === prefix + '/api/bond' || path.pathname.startsWith(prefix + '/api/bond/')) {
        if (!bound || !bond) throw requestError('长期好感模块未启用', 409);
        const sub = path.pathname === prefix + '/api/bond' ? '' : path.pathname.slice((prefix + '/api/bond/').length);
        const bondPayload = (readObj, packOverride) => {
          const packId = String(packOverride || readObj.archetype || 'tsundere').trim();
          const packs = listTonePacks({ stateDir: correctionDir });
          const activePack = loadTonePack(packId, { stateDir: correctionDir });
          const toneGrids = getAllStageGrids(packId, { stateDir: correctionDir });
          return { ...readObj, packs, activePack, toneGrids };
        };
        if (req.method === 'GET' && !sub) {
          return json(res, 200, bondPayload(bond.read(), path.searchParams.get('pack')));
        }
        if (req.method === 'POST') {
          const input = await body(req);
          if (!dictionary(input)) throw requestError('长期好感请求无效');
          if (sub === 'score') {
            const val = Number(input.score);
            if (!Number.isFinite(val) || val < 0 || val > 1000) throw requestError('好感分须为 0–1000 之间的数字');
            return json(res, 200, bondPayload(bond.setScore(val, { reason: String(input.reason || 'panel_slider') })));
          }
          if (sub === 'config') {
            return json(res, 200, bondPayload(bond.configure(input)));
          }
          if (sub === 'cell') {
            const packId = String(input.packId || bond.archetype?.() || 'tsundere').trim();
            const stage = Number(input.stage);
            const cellKey = String(input.cellKey || '').trim();
            const patch = dictionary(input.patch) ? input.patch : {};
            saveTonePackCell({ stateDir: correctionDir, packId, stage, cellKey, patch });
            return json(res, 200, bondPayload(bond.read(), packId));
          }
          if (sub === 'review') {
            return json(res, 200, bond.requestReview({ date: input.date, force: input.force !== false }));
          }
        }
        throw requestError('请求方法不支持', 405);
      }
      if (path.pathname === prefix + '/api/state/history') {
        if (!bound) throw requestError('当前会话未绑定',409);
        if (req.method !== 'GET') throw requestError('请求方法不支持',405);
        return json(res,200,readHistory(path.searchParams.get('hours') ?? 24));
      }
      if (path.pathname === prefix + '/api/state') {
        if (!bound) throw requestError('当前会话未绑定',409);
        if (req.method === 'GET') return json(res,200,readState());
        if (req.method === 'PUT') return json(res,200,applyState(await body(req)));
        if (req.method === 'DELETE') return json(res,200,applyState({clear:true}));
        throw requestError('请求方法不支持',405);
      }
      const tuning = /^\/dsh-companion\/api\/pressure\/(settings|preview)$/u.exec(path.pathname);
      if (tuning) {
        if (!bound || !pressure) throw requestError('当前会话未启用数值调测',409);
        const mode = tuning[1];
        if (mode === 'settings' && req.method === 'GET') {
          const live = getModules().life.at();
          let snap = null;
          try { snap = coreFor()?.snapshot?.({ at:Date.now() }); } catch { snap = null; }
          return json(res,200,{...pressure.settings(),live:{mood:snap ? snap.mood : Math.round((live.mood.valence+1)*50),
            energy:snap ? snap.energy : Math.round(live.energy),pressure:live.pressure,time:live.time,zone:live.zone,
            date:live.date,current:live.current?.activity ?? '',
            next:live.next?.activity ?? '',remaining:live.remaining,
            dayType:live.day?.dayType?.name ?? '',
            offsets:live.offsets ?? null}});
        }
        if (mode === 'settings' && req.method === 'PUT') return json(res,200,pressure.configure(await body(req)));
        if (mode === 'preview' && req.method === 'POST') return json(res,200,pressure.preview(await body(req)));
        throw requestError('请求方法不支持',405);
      }
      const creative = /^\/dsh-companion\/api\/creation\/(jobs|settings|assets|asset|base|links|file|send|status)$/u.exec(path.pathname);
      if (creative) {
        if (!bound || !creation) throw requestError('当前测试会话未启用创作模块',409);
        const mode = creative[1];
        const query = path.searchParams;
        const inline = query.get('inline') === '1';
        if (req.method === 'GET') {
          if (mode === 'jobs') return json(res,200,{jobs:creation.list()});
          if (mode === 'settings') return json(res,200,creation.settings());
          if (mode === 'status') return json(res,200,creation.statusReport());
          if (mode === 'assets') return json(res,200,creation.assets(query.get('date'),{
            category:query.get('category') ?? '',kind:query.get('kind') ?? '',
            page:Number(query.get('page') ?? 1),pageSize:Number(query.get('pageSize') ?? 30),
            includeArchived:query.get('includeArchived') === '1'}));
          if (mode === 'asset') return json(res,200,creation.asset(query.get('id')));
          if (mode === 'file') {
            const file = query.get('asset')
              ? creation.assetFile(query.get('asset'))
              : creation.file(query.get('jobId'),Number(query.get('index')));
            const data = readFileSync(file.path);
            res.writeHead(200,{'content-type':mediaContentType(file),'content-length':data.length,
              'cache-control':'no-store','x-content-type-options':'nosniff',
              // inline=1 给 <img>/<a> 直接预览；否则按附件下载，文件名走 RFC 5987 编码。
              'content-disposition':inline ? 'inline' : "attachment; filename*=UTF-8''" +
                encodeURIComponent(file.downloadName).replace(/['()*]/gu,char => '%' + char.charCodeAt(0).toString(16))});
            return res.end(data);
          }
        } else if (req.method === 'POST' && mode !== 'file') {
          const input = await body(req,mode === 'assets' ? 6 * 1024 * 1024 : requestLimit);
          if (!dictionary(input)) throw requestError('创作请求无效');
          if (mode === 'jobs') {
            if (!/^[a-f0-9-]{36}$/u.test(String(input.operationId ?? ''))) throw requestError('提交操作号无效');
            return json(res,202,creation.submit(input,{kind:'manual',id:'panel/' + input.operationId}));
          }
          if (mode === 'settings') return json(res,200,creation.configure(input));
          if (mode === 'assets') return json(res,201,await creation.addAsset(input));
          if (mode === 'base') return json(res,200,creation.setBase(input.id ?? null));
          if (mode === 'links') return json(res,200,creation.link(input.date,input.links));
          if (mode === 'send') return json(res,200,await creation.send(input.jobId,input.index));
        } else if (req.method === 'PATCH' && mode === 'assets') {
          const input = await body(req);
          if (!dictionary(input)) throw requestError('素材修改无效');
          return json(res,200,creation.updateAsset(input));
        } else if (req.method === 'DELETE' && mode === 'assets') {
          return json(res,200,await creation.removeAsset({id:query.get('id'),hard:query.get('hard') === '1',
            confirm:query.get('confirm') ?? ''}));
        }
        throw requestError('请求方法不支持',405);
      }
      if (path.pathname === prefix + '/api/friends' || path.pathname === prefix + '/api/friends/import') {
        if (!bound || !writes) throw requestError('当前测试会话未启用友人账',409);
        const importing = path.pathname.endsWith('/import');
        if (req.method === 'GET' && !importing)
          return json(res,200,{entries:writes.friends.list({query:path.searchParams.get('query') ?? ''})});
        if (req.method !== 'POST') throw requestError('请求方法不支持',405);
        const input = await body(req);
        if (!dictionary(input)) throw requestError('友人账请求无效');
        if (importing) return json(res,200,writes.friends.import(input.data,input.ownerQQ));
        const {operationId,...command} = input;
        if (typeof operationId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/iu.test(operationId))
          throw requestError('人物卡操作号无效');
        return json(res,200,writes.update({...command,target:'relation'},{kind:'panel'},operationId));
      }
      if (path.pathname === prefix + '/api/calendar') {
        if (!bound || !calendar) throw requestError('请先绑定测试会话和 QQ 对话',409);
        if (req.method === 'GET') return json(res,200,calendar.read(Object.fromEntries(path.searchParams)));
        if (req.method === 'POST') {
          const input = await body(req);
          if (!writes || !dictionary(input?.value)) return json(res,200,calendar.write(input));
          const {type,value:{id,...value},operationId,ifRevision} = input;
          const command = {target:'plan',op:id || type === 'record' ? 'set' : 'append',id,ifRevision,patch:{type,value}};
          return json(res,200,writes.update(command,{kind:'panel'},operationId));
        }
        throw requestError('请求方法不支持',405);
      }
      if (path.pathname === prefix + '/api/memory/entry') {
        if (!bound || !writes) throw requestError('当前测试会话未启用记忆写入',409);
        if (req.method !== 'POST') throw requestError('请求方法不支持',405);
        const input = await body(req);
        if (!dictionary(input) || typeof input.operationId !== 'string' ||
            !/^[a-z0-9][a-z0-9_-]{0,79}$/iu.test(input.operationId)) throw requestError('记忆操作号无效');
        const {operationId,...request} = input;
        return json(res,200,writes.update({...request,target:'memory'},{kind:'panel'},operationId));
      }
      if (path.pathname === prefix + '/api/desktop-pet' || path.pathname === prefix + '/api/desktop-pet/status' ||
          path.pathname === prefix + '/api/desktop-pet/say') {
        if (!desktopPet) throw requestError('桌宠通道未启用', 409);
        if (path.pathname === prefix + '/api/desktop-pet/status') {
          return json(res,200,await desktopPet.status());
        }
        if (path.pathname === prefix + '/api/desktop-pet/say') {
          if (req.method !== 'POST') throw requestError('请求方法不支持',405);
          const input = await body(req);
          return json(res,200,await desktopPet.test(input?.text));
        }
        if (req.method === 'GET') return json(res,200,desktopPet.read());
        if (req.method === 'POST') {
          const input = await body(req);
          return json(res,200,await desktopPet.save(input));
        }
        throw requestError('请求方法不支持',405);
      }
      if (path.pathname === prefix + '/api/memory') {
        if (!bound) throw requestError('请先绑定测试会话和 QQ 对话',409);
        if (req.method === 'GET') {
          const result = memory.list(Object.fromEntries(path.searchParams));
          const layers = store.effective().memoryDir ? null : writes?.memoryStats?.();
          const localEntries = layers
            ? (writes.memoryAll?.() ?? []).slice().sort((a,b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0,100)
            : [];
          return json(res,200,{...result,localL1:layers?.L1 ?? 0,localL2:layers?.L2 ?? 0,localEntries});
        }
        if (req.method === 'POST') {
          const input = await body(req);
          return json(res,200,memory.create(input));
        }
        throw requestError('请求方法不支持',405);
      }
      const memoryItem = /^\/dsh-companion\/api\/memory\/([^/]+)$/u.exec(path.pathname);
      if (memoryItem && req.method === 'PATCH' && !['entry','preview','settings'].includes(memoryItem[1])) {
        if (!bound) throw requestError('请先绑定测试会话和 QQ 对话',409);
        const input = await body(req);
        return json(res,200,memory.update(decodeURIComponent(memoryItem[1]),input));
      }
      if (path.pathname.startsWith(prefix + '/api/bili/qr/')) {
        if (!biliQr) throw requestError('B站扫码登录未接入', 503);
        const action = path.pathname.slice(prefix.length + '/api/bili/qr/'.length);
        if (action === 'start' && req.method === 'POST') return json(res, 200, await biliQr.start());
        if (action === 'poll' && req.method === 'GET') return json(res, 200, await biliQr.poll(path.searchParams.get('id') ?? ''));
        if (action === 'cancel' && req.method === 'POST') {
          const input = await body(req);
          return json(res, 200, await biliQr.cancel(input?.id ?? ''));
        }
        throw requestError('请求方法不支持', 405);
      }
      if (path.pathname === prefix + '/api/persona') {
        if (!persona) throw requestError('人格卡设置未接入', 503);
        if (req.method === 'GET') return json(res, 200, { ...persona.read(), revision:0, bound:true });
        if (req.method !== 'PUT') throw requestError('请求方法不支持', 405);
        const form = await body(req);
        if (!dictionary(form)) throw requestError('设置内容无效');
        return json(res, 200, { ...persona.write(form.values ?? {}), revision:0, bound:true });
      }
      if (path.pathname === prefix + '/api/qq/wake') {
        if (!integration?.qq) throw requestError('QQ 设置未接入', 503);
        if (req.method === 'GET') return json(res, 200, { groups:await integration.qq.wakeGroups(), bound:true });
        if (req.method !== 'PUT') throw requestError('请求方法不支持', 405);
        const form = await body(req);
        if (!dictionary(form)) throw requestError('设置内容无效');
        return json(res, 200, { ...(await integration.qq.setGroupWake(form.key, form.config ?? {})), bound:true });
      }
      if (path.pathname === prefix + '/api/qq' || path.pathname === prefix + '/api/bili') {
        const name = path.pathname.endsWith('/bili') ? 'bili' : 'qq';
        const settings = integration?.[name];
        if (!settings) throw requestError('剥离包设置未接入', 503);
        if (req.method === 'GET') return json(res, 200, { ...settings.read(), revision:0, bound:true });
        if (req.method !== 'PUT') throw requestError('请求方法不支持', 405);
        const form = await body(req);
        if (!dictionary(form)) throw requestError('设置内容无效');
        return json(res, 200, { ...(await settings.write(form.values ?? {})), revision:0, bound:true });
      }
      const match = /^\/dsh-companion\/api\/([a-z]+)(?:\/(preview|settings))?$/.exec(path.pathname);
      const page = match && Object.hasOwn(pages, match[1]) ? pages[match[1]] : null;
      if (!page) throw requestError('找不到设置页',404);
      if (match[2] === 'settings') {
        if (match[1] !== 'memory') throw requestError('找不到设置页',404);
        if (req.method === 'GET')
          return json(res,200,{...page.read(path.searchParams.get('date')), revision:store.revision(match[1])});
        if (!bound) throw requestError('请先绑定测试会话和 QQ 对话',409);
        if (req.method !== 'PUT') throw requestError('请求方法不支持',405);
        const form = await body(req);
        if (!dictionary(form)) throw requestError('设置内容无效');
        const value = page.validate(form.values, store.effective());
        return json(res,200,{revision:store.update(match[1],form.revision,value,activate)});
      }
      if (!match[2] && req.method === 'GET')
        return json(res,200,{...page.read(path.searchParams.get('date')), revision:store.revision(match[1])});
      if (!bound) throw requestError('请先绑定测试会话和 QQ 对话',409);
      if (match[2] && req.method === 'POST' && page.preview) return json(res,200,await page.preview((await body(req))?.query));
      if (!match[2] && req.method === 'PUT') {
        const form = await body(req);
        if (!dictionary(form)) throw requestError('设置内容无效');
        const value = page.validate(form.values, store.effective());
        return json(res,200,{revision:store.update(match[1],form.revision,value,activate)});
      }
      throw requestError('请求方法不支持',405);
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      json(res,error.status ?? (error.code ? 500 : 400),
        {error:error.code ? '读取或保存设置失败，请检查数据文件及目录权限。' : error.message});
    }
  };
}

