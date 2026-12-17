/**
 * Shared 魂核 (Companion Gate) runtime assembler for Antigravity.
 * Used by:
 *   - Hooks (read-only / fast mode: no timers)
 *   - MCP Server (tool execution + MCP App panel API)
 *   - Sidecar Daemon (full background loop: probe, desktop-pet, creation pump, pressure monitor)
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  ensureInitializedDataDir,
  getBoundSession,
  getBoundSessionByKey,
  getPaths,
  loadRuntimeConfig,
  readJsonSafe,
  registerBoundSession,
  unregisterBoundSession,
} from './ag-paths.js';
import { createPanelStore, panelHandler } from './panel.js';
import { openProbeLog } from './probe.js';
import { openFeatures } from '../core/router.js';
import { openActivity } from '../providers/activity.js';
import { openCalendar } from '../providers/calendar.js';
import { openWrites } from '../core/state-writes.js';
import { openPressure } from '../providers/pressure.js';
import { openLife } from '../providers/life.js';
import { openStateCore } from '../core/state-core.js';
import { openCreation } from '../providers/creation.js';
import { openOwnerBond } from '../providers/owner-bond.js';
import { createMemoryManager } from '../providers/memory-graph.js';


import { openVoice } from './voice.js';

import { openPersonaSettings } from './persona-settings.js';

const stderrLogger = {
  info: (...a) => console.error(...a),
  warn: (...a) => console.error(...a),
  error: (...a) => console.error(...a),
};

export function buildCompanionRuntime({
  monthlyArchive,
  conversationId = '',
  mode = 'light', // 'light' (hooks) | 'mcp' (tools/panel) | 'daemon' (sidecar)
  logger = stderrLogger,
} = {}) {
  const paths = ensureInitializedDataDir();
  if (!process.env.DSH_HOME) process.env.DSH_HOME = paths.dataRoot;
  process.env.COMPANION_BRIDGE_ROOT = paths.bridgeRoot;

  const baseConfig = loadRuntimeConfig();
  const boundById = conversationId ? getBoundSession(conversationId) : null;
  const mainKey = baseConfig.conversationKey || boundById?.conversationKey || '';
  const mainBound = mainKey ? getBoundSessionByKey(mainKey) : null;
  const probeBound = getBoundSessionByKey(`probe:${baseConfig.roleId || '小鲸鱼'}`);
  const actionBound = getBoundSessionByKey(`action:${baseConfig.roleId || '小鲸鱼'}`);

  const config = {
    ...baseConfig,
    conversationKey: boundById?.conversationKey || mainKey || '',
    testSessionId: mainBound?.conversationId || (boundById ? conversationId : '') || baseConfig.testSessionId || '',
    probe: {
      ...baseConfig.probe,
      ...(probeBound?.conversationId ? { gameSessionId: probeBound.conversationId } : {}),
      ...(actionBound?.conversationId ? { actionSessionId: actionBound.conversationId } : {}),
    },
  };

  const bound = Boolean(config.conversationKey);
  const store = createPanelStore(config);
  const runtime = (values) => ({ ...values, multipliers: () => store.multipliers(), eventTasks: () => calendar?.listTasks() ?? [] });
  const options = runtime(store.effective());
  options.testSessionId = config.testSessionId;

  const report = (source, error) => {
    logger?.warn?.(`[companion-gate] ${source}: ${error?.message ?? error}`);
  };

  const activity = bound ? openActivity(options) : null;
  const calendar = bound ? openCalendar(options, () => modules.life.at().date) : null;
  const bond = bound ? openOwnerBond(options) : null;
  if (bond) {
    options.bondStage = () => bond.stage();
    options.bondArchetype = () => bond.archetype();
    options.onProactiveOutreach = (info) => bond.recordProactiveOutreach(info);
  }
  let modules;
  let probeRef = null;
  const writes = bound && options.stateWrites === true
    ? openWrites(options, calendar, () => modules, report, (receipt) => probeRef?.observed?.(receipt))
    : null;
  const pressure = writes ? openPressure(options, { fetcher: options.pressureFetch }) : null;

  const buildStateCore = () => {
    if (!bound) return null;
    const writeLog = mode === 'daemon' ? openProbeLog(config) : () => {};
    const holder = {
      main: null,
      game: null,
      sessionId: config.testSessionId,
      gameSessionId: '',
      forSession(sid) {
        return sid && sid === holder.gameSessionId && holder.game ? holder.game : holder.main;
      },
      refresh(next = options) {
        const life = openLife(next);
        holder.main = openStateCore({
          life, writes, pressure,
          stateDir: next.stateDir, roleId: next.roleId,
          conversationKey: next.conversationKey,
          multipliers: next.multipliers,
          log: (line) => { try { writeLog(line + ' instance=main'); } catch {} },
        });
        const gid = next.probe?.gameMode !== false ? (next.probe?.gameSessionId || '') : '';
        holder.gameSessionId = gid;
        holder.game = gid ? openStateCore({
          life, writes, pressure,
          stateDir: next.stateDir, roleId: next.roleId,
          conversationKey: 'probe-game/' + next.conversationKey,
          multipliers: next.multipliers,
          log: (line) => { try { writeLog(line + ' instance=game'); } catch {} },
        }) : null;
      },
    };
    holder.refresh(options);
    return holder;
  };

  const stateCore = buildStateCore();
  const makeModules = (values) => openFeatures(
    runtime({ ...values, stateService: writes, pressureService: pressure, monthlyArchive }),
    () => activity?.last() ?? '',
    report
  );
  modules = makeModules(options);
  if (stateCore) modules.stateCore = stateCore;

  const memoryManager = createMemoryManager(() => modules.whale, { report, backupFolder:join(paths.dataRoot,'backups','graph') });
  modules.memoryManager = memoryManager;

  const bridgeConfig={},sendOptions=options,qqSend=null,qqImage=null;
  const voice = bound ? openVoice(options) : null;
  const integration = null;
  const persona = openPersonaSettings({ home: paths.surfcoreHome });
  const biliQr=null,nativeSend=null;
  const creation = bound && options.creation === true
    ? openCreation(options, {
      report,
      transport: options.creationTransport,
      nativeSend,
      log: (line) => { try { logger?.info?.(line); } catch {} },
      life(date) {
        const current = modules.life.at();
        if (!date || date === current.date) return current;
        return { date, day: modules.life.preview(date).day };
      },
    })
    : null;

  return {
    paths,
    monthlyArchive,
    config,
    options,
    bound,
    store,
    activity,
    calendar,
    writes,
    pressure,
    stateCore,
    modules,
    makeModules,
    memoryManager,
    qqSend,
    sendOptions,
    qqImage,
    voice,
    integration,
    persona,
    biliQr,
    creation,
    bond,
    bridgeConfig,
    setProbe(p) { probeRef = p; },
    createPanelDispatcher({ desktopPet = null, probe = null } = {}) {
      const readHeartbeat = () => {
        const hb = readJsonSafe(join(paths.dataRoot, 'runtime-heartbeat.json'), null);
        return hb && Date.now() - Number(hb.at || 0) < 30_000 ? hb : null;
      };
      const fallbackDiagnostics = () => {
        const eff = store.effective();
        const roleId = eff.roleId || '小鲸鱼';
        const gameId = String(eff.probe?.gameSessionId || '').trim();
        const actionId = String(eff.probe?.actionSessionId || '').trim();
        return {
          configured: eff.testSessionId || null,
          actual: eff.testSessionId || null,
          bindingMismatch: false,
          main: {
            live: Boolean(eff.testSessionId),
            status: eff.testSessionId ? 'idle' : null,
            idle: Boolean(eff.testSessionId),
          },
          game: {
            split: eff.probe?.gameMode !== false,
            configured: gameId || null,
            live: Boolean(getBoundSessionByKey(`probe:${roleId}`)?.conversationId === gameId && gameId),
            status: gameId ? 'bound' : null,
            idle: Boolean(gameId),
          },
          action: {
            enabled: Boolean(actionId),
            configured: actionId || null,
            live: Boolean(getBoundSessionByKey(`action:${roleId}`)?.conversationId === actionId && actionId),
            status: actionId ? 'bound' : null,
            idle: Boolean(actionId),
          },
          clock: { remaining: null, paused: false, generation: 0 },
          pending: { probe: false, action: false },
          owner: { turn: null, kind: null, choice: null },
          lastSkip: null,
          resumeInFlight: false,
          lastResumeError: null,
        };
      };
      const handler = panelHandler({
        connection: { requestRejection: () => false },
        store,
        bound,
        activity,
        calendar,
        writes,
        creation,
        bond,
        pressure,
        voice,
        integration,
        biliQr,
        persona,
        getModules: () => modules,
        memoryManager,
        desktopPet,
        stateCore: () => stateCore,
        stateSessionId: config.testSessionId,
        stateDir: paths.stateDir,
        diagnostics: () => probe?.diagnose?.() ?? readHeartbeat()?.probeDiagnostics ?? fallbackDiagnostics(),
        status: () => probe?.status?.() ?? readHeartbeat()?.probeStatus ?? { phase: readHeartbeat()?.probePhase || (bound ? 'waiting_idle' : 'unbound'), remainingMs: null },
        activate(next, page) {
          if (page !== 'probe') Object.assign(modules, makeModules(next));
          if (page === 'probe') {
            const roleId = next.roleId || '小鲸鱼';
            const gid = String(next.probe?.gameSessionId || '').trim();
            const aid = String(next.probe?.actionSessionId || '').trim();
            if (gid) {
              registerBoundSession({ conversationId: gid, key: `probe:${roleId}`, role: 'probe', conversationKey: next.conversationKey || '', roleId });
            } else {
              unregisterBoundSession(`probe:${roleId}`);
            }
            if (aid) {
              registerBoundSession({ conversationId: aid, key: `action:${roleId}`, role: 'action', conversationKey: next.conversationKey || '', roleId });
            } else {
              unregisterBoundSession(`action:${roleId}`);
            }
          }
          try { stateCore?.refresh(runtime(next)); } catch (e) { report('state-core.refresh', e); }
          try { voice?.configure(next.voice); } catch (e) { report('voice.configure', e); }
          probe?.configure?.(next.probe);
        },
      });
      return async (method, pathAndQuery, bodyObj = null) => {
        const url = pathAndQuery.startsWith('/dsh-companion')
          ? pathAndQuery
          : `/dsh-companion${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`;
        const rawBody = bodyObj !== null && bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
        const req = {
          url,
          method: String(method || 'GET').toUpperCase(),
          headers: {
            'x-companion-ui': '1',
            host: '127.0.0.1',
            ...(rawBody ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(rawBody)) } : {}),
          },
          socket: { remoteAddress: '127.0.0.1' },
          async *[Symbol.asyncIterator]() {
            if (rawBody) yield Buffer.from(rawBody, 'utf8');
          },
        };
        return await new Promise((resolve) => {
          let statusCode = 200;
          let headers = {};
          const chunks = [];
          const res = {
            headersSent: false,
            writeHead(code, h = {}) {
              statusCode = code;
              headers = h;
              this.headersSent = true;
            },
            end(chunk) {
              if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
              const buf = Buffer.concat(chunks);
              const ctype = String(headers['content-type'] ?? '');
              if (ctype.includes('application/json')) {
                try { resolve({ status: statusCode, headers, data: JSON.parse(buf.toString('utf8')) }); }
                catch { resolve({ status: statusCode, headers, text: buf.toString('utf8') }); }
              } else if (ctype.startsWith('image/') || ctype.startsWith('audio/')) {
                resolve({ status: statusCode, headers, base64: buf.toString('base64'), contentType: ctype });
              } else {
                resolve({ status: statusCode, headers, text: buf.toString('utf8') });
              }
            },
          };
          void handler(req, res);
        });
      };
    },
  };
}

