// 魂核面板的 SurfCore 接入设置：QQ 桥 / B站。
// 只读写剥离包自己的 config.json 与 bili.config.json；不动凭据文件内容。
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { surfcoreRoot as resolveSurfcoreRoot } from './release-paths.js';

const DEFAULT_ROOT = resolveSurfcoreRoot();
const DEFAULT_HOME = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'surfcore');

function readJson(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')); }
  catch { return fallback; }
}
function backup(file) {
  try {
    if (!existsSync(file)) return;
    const dir = join(dirname(file), 'backups');
    mkdirSync(dir, { recursive:true });
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    copyFileSync(file, join(dir, file.split(/[\\/]/u).pop() + '.bak-ui-' + stamp));
  } catch { /* 备份失败不阻塞保存 */ }
}
function writeJson(file, value) {
  backup(file);
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
}
function readText(file) {
  try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
}
const text = value => String(value ?? '').trim();
const list = value => Array.isArray(value)
  ? value.map(text).filter(Boolean)
  : text(value).split(/[,，\s]+/u).map(text).filter(Boolean);
const lines = value => Array.isArray(value)
  ? value.map(text).filter(Boolean)
  : String(value ?? '').split(/\r?\n/u).map(text).filter(Boolean);
const num = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
};

export function openIntegrationSettings({ root = DEFAULT_ROOT, home = DEFAULT_HOME } = {}) {
  const configFile = join(root, 'config.json');
  const biliConfigFile = join(home, 'bili.config.json');
  const credentialsFile = join(home, 'bili', 'credentials.json');

  function config() {
    const value = readJson(configFile);
    if (!value || typeof value !== 'object') throw new Error('读不到 SurfCore config.json');
    return value;
  }

  const consoleTokenFile = join(root, 'state', 'console-token');
  const consoleTokenOf = c => text(c.consoleToken) || readText(consoleTokenFile);
  let dshWebUrl = '';

  function setDshUrl(url) { dshWebUrl = text(url); }

  async function bridgeStatus(port, token) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/api/status', {
        headers:{ 'x-console-token':token }, signal:AbortSignal.timeout(1500),
      });
      return response.ok ? await response.json().catch(() => ({})) : null;
    } catch { return null; }
  }

  async function portAlive(port, token) {
    try {
      await fetch('http://127.0.0.1:' + port + '/api/status', {
        headers:{ 'x-console-token':token }, signal:AbortSignal.timeout(1200),
      });
      return true;
    } catch { return false; }
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function spawnBridgeProcess() {
    try {
      const child = spawn(process.env.DSH_NODE_EXECUTABLE || process.execPath, [join(root, 'src', 'bridge.js')], {
        cwd:root,
        env:{ ...process.env, ...(dshWebUrl ? { DSH_WEB_URL:dshWebUrl } : {}) },
        detached:true, stdio:'ignore', windowsHide:true,
      });
      child.unref();
      return { ok:true, pid:child.pid ?? null };
    } catch (error) {
      return { ok:false, error:'拉起桥失败：' + (error?.message ?? error) };
    }
  }

  async function ensureBridge() {
    const c = config();
    const port = num(c.consolePort, 1, 65535, 3100);
    const token = consoleTokenOf(c);
    if (await portAlive(port, token)) {
      const status = await bridgeStatus(port, token);
      // DSH 端口会随重启变化；桥进程还活着但指着旧端口时，必须重启它。
      if (dshWebUrl && status?.dshBaseUrl && status.dshBaseUrl !== dshWebUrl) {
        return { ...(await restartBridge()), staleBaseUrl:status.dshBaseUrl };
      }
      return { ok:true, already:true };
    }
    const started = spawnBridgeProcess();
    if (!started.ok) return started;
    for (let i = 0; i < 60; i += 1) {
      await sleep(500);
      if (await portAlive(port, token)) return { ok:true, started:true, pid:started.pid };
    }
    return { ok:false, error:'桥拉起后 30 秒仍未监听控制台端口' };
  }

  async function restartBridge() {
    const c = config();
    const port = num(c.consolePort, 1, 65535, 3100);
    const token = consoleTokenOf(c);
    if (!token) return { ok:false, error:'缺少 consoleToken，配置已保存但未重载桥' };
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/api/restart', {
        method:'POST', headers:{ 'x-console-token':token, 'content-type':'application/json' },
        body:'{}', signal:AbortSignal.timeout(20_000),
      });
      if (!response.ok) return { ok:false, error:'桥重启返回 HTTP ' + response.status };
    } catch (error) {
      return { ok:false, error:'桥重启请求失败：' + (error?.message ?? error) };
    }
    // 控制台 /api/restart 只会退出进程；先给守护窗口/自身重启留 12 秒，
    // 仍没恢复才自己拉起，避免和正在启动的桥抢端口。
    for (let i = 0; i < 24; i += 1) {
      await sleep(500);
      if (await portAlive(port, token)) return { ok:true };
    }
    const started = spawnBridgeProcess();
    if (!started.ok) return started;
    for (let i = 0; i < 60; i += 1) {
      await sleep(500);
      if (await portAlive(port, token)) return { ok:true, respawned:true };
    }
    return { ok:false, error:'桥已退出，自动拉起后 30 秒仍未恢复' };
  }

  const qq = {
    read() {
      const c = config();
      return {
        values:{
          wsUrl:text(c.snowluma?.wsUrl) || 'ws://127.0.0.1:3001',
          httpUrl:text(c.snowluma?.httpUrl) || 'http://127.0.0.1:3000',
          followDiscoveredEndpoint:c.snowluma?.followDiscoveredEndpoint !== false,
          botQQ:text(c.botQQ),
          ownerQQ:text(c.ownerQQ),
          allowPrivate:list(c.allow?.private).join(', '),
          allowGroups:list(c.allow?.groups).join(', '),
          consolePort:num(c.consolePort, 1, 65535, 3100),
          socialEnabled:c.socialV2?.enabled !== false,
          maxReplyChars:num(c.socialV2?.maxReplyChars, 50, 2000, 500),
          proactiveEnabled:c.socialV2?.proactive?.enabled !== false,
          wakeMode:text(c.socialV2?.wake?.defaultMode) || 'diving',
          wakeInfinite:c.socialV2?.wake?.recommendedDefaultInfinite !== false,
          wakeSleepMinMin:num((c.socialV2?.wake?.recommendedSleepMinMs ?? 300000) / 60000, 1, 1440, 5),
          wakeSleepMaxMin:num((c.socialV2?.wake?.recommendedSleepMaxMs ?? 7200000) / 60000, 1, 7200, 120),
          wakeAtMention:c.socialV2?.wake?.recommendedAtMention !== false,
          wakeNameMention:c.socialV2?.wake?.recommendedNameMention !== false,
          wakeQuestion:c.socialV2?.wake?.recommendedQuestion !== false,
          wakePoke:c.socialV2?.wake?.recommendedPoke !== false,
          wakeKeywords:list(c.socialV2?.wake?.recommendedKeywords).join(', '),
          wakeProbability:Math.max(0, Math.min(1, Number(c.socialV2?.wake?.recommendedProbability) || 0)),
          wakeMaxPerMinute:num(c.socialV2?.wake?.maxWakePerMinute, 0, 120, 1),
          wakeMaxPerHour:num(c.socialV2?.wake?.maxWakePerHour, 0, 500, 12),
          wakeBatchSec:num((c.socialV2?.wake?.batchWindowMs ?? 6000) / 1000, 1, 120, 6),
          wakeBatchPrivateSec:num((c.socialV2?.wake?.batchWindowPrivateMs ?? 4000) / 1000, 1, 120, 4),
          wakeBatchDirectSec:num((c.socialV2?.wake?.batchWindowDirectMs ?? 3000) / 1000, 1, 120, 3),
          wakeNoActionLimit:num(c.socialV2?.wake?.noActionLimit, 0, 50, 3),
          wakePreSleepEnabled:c.socialV2?.wake?.preSleepWaitEnabled === true,
          wakePreSleepMin:num((c.socialV2?.wake?.preSleepWaitMs ?? 300000) / 60000, 1, 120, 5),
          wakeReplyCheck:c.socialV2?.wake?.replyCheck !== false,
          tokenGuardEnabled:c.socialV2?.tokenGuard?.enabled !== false,
          tokenMaxWakesPerDay:num(c.socialV2?.tokenGuard?.maxWakesPerDay, 0, 500, 20),
          tokenPrivateMaxWakesPerDay:num(c.socialV2?.tokenGuard?.privateMaxWakesPerDay, 0, 500, 10),
          tokenMinWakeGapMin:num((c.socialV2?.tokenGuard?.minWakeGapMs ?? 120000) / 60000, 0, 1440, 2),
          tokenDirectBypassGap:c.socialV2?.tokenGuard?.directBypassGap !== false,
          tokenDirectBypassDay:c.socialV2?.tokenGuard?.directBypassDay !== false,
          tokenReplyCheckFree:c.socialV2?.tokenGuard?.replyCheckFree !== false,
          tokenMaxOutboundPerTurn:num(c.socialV2?.tokenGuard?.maxOutboundPerTurn, 1, 50, 8),
          tokenMaxDailyCost:Math.max(0, Number(c.socialV2?.tokenGuard?.maxDailyCostCNY) || 0),
          tokenPerGroupEnabled:c.socialV2?.tokenGuard?.perGroupEnabled === true,
          tokenPerGroupDailyCost:Math.max(0, Number(c.socialV2?.tokenGuard?.perGroupDailyCostCNY) || 0),
        },
        secrets:{ hasAccessToken:!!text(c.snowluma?.accessToken), hasConsoleToken:!!consoleTokenOf(c) },
      };
    },
    write(values = {}) {
      const c = config();
      const wsUrl = text(values.wsUrl);
      const httpUrl = text(values.httpUrl);
      if (!/^wss?:\/\//u.test(wsUrl)) throw new Error('WebSocket 地址需要 ws:// 或 wss://');
      if (!/^https?:\/\//u.test(httpUrl)) throw new Error('HTTP 地址需要 http:// 或 https://');
      const accessToken = text(values.accessToken);
      const consoleToken = text(values.consoleToken);
      c.snowluma = { ...(c.snowluma ?? {}), wsUrl, httpUrl,
        followDiscoveredEndpoint:values.followDiscoveredEndpoint !== false };
      if (accessToken) c.snowluma.accessToken = accessToken;
      c.botQQ = /^\d{5,15}$/u.test(text(values.botQQ)) ? Number(text(values.botQQ)) : text(values.botQQ);
      c.ownerQQ = text(values.ownerQQ);
      c.allow = { ...(c.allow ?? {}), private:list(values.allowPrivate), groups:list(values.allowGroups) };
      c.consolePort = num(values.consolePort, 1, 65535, 3100);
      if (consoleToken) c.consoleToken = consoleToken;
      c.socialV2 = { ...(c.socialV2 ?? {}), enabled:values.socialEnabled !== false,
        maxReplyChars:num(values.maxReplyChars, 50, 2000, 500),
        proactive:{ ...(c.socialV2?.proactive ?? {}), enabled:values.proactiveEnabled !== false },
        wake:{ ...(c.socialV2?.wake ?? {}),
          defaultMode:values.wakeMode === 'active' ? 'active' : 'diving',
          recommendedDefaultInfinite:values.wakeInfinite !== false,
          recommendedSleepMinMs:num(values.wakeSleepMinMin, 1, 1440, 5) * 60000,
          recommendedSleepMaxMs:num(values.wakeSleepMaxMin, 1, 7200, 120) * 60000,
          recommendedAtMention:values.wakeAtMention !== false,
          recommendedNameMention:values.wakeNameMention !== false,
          recommendedQuestion:values.wakeQuestion !== false,
          recommendedPoke:values.wakePoke !== false,
          recommendedKeywords:list(values.wakeKeywords),
          recommendedProbability:Math.max(0, Math.min(1, Number(values.wakeProbability) || 0)),
          maxWakePerMinute:num(values.wakeMaxPerMinute, 0, 120, 1),
          maxWakePerHour:num(values.wakeMaxPerHour, 0, 500, 12),
          batchWindowMs:num(values.wakeBatchSec, 1, 120, 6) * 1000,
          batchWindowPrivateMs:num(values.wakeBatchPrivateSec, 1, 120, 4) * 1000,
          batchWindowDirectMs:num(values.wakeBatchDirectSec, 1, 120, 3) * 1000,
          noActionLimit:num(values.wakeNoActionLimit, 0, 50, 3),
          preSleepWaitEnabled:values.wakePreSleepEnabled === true,
          preSleepWaitMs:num(values.wakePreSleepMin, 1, 120, 5) * 60000,
          replyCheck:values.wakeReplyCheck !== false,
        },
        tokenGuard:{ ...(c.socialV2?.tokenGuard ?? {}),
          enabled:values.tokenGuardEnabled !== false,
          maxWakesPerDay:num(values.tokenMaxWakesPerDay, 0, 500, 20),
          privateMaxWakesPerDay:num(values.tokenPrivateMaxWakesPerDay, 0, 500, 10),
          minWakeGapMs:num(values.tokenMinWakeGapMin, 0, 1440, 2) * 60000,
          directBypassGap:values.tokenDirectBypassGap !== false,
          directBypassDay:values.tokenDirectBypassDay !== false,
          replyCheckFree:values.tokenReplyCheckFree !== false,
          maxOutboundPerTurn:num(values.tokenMaxOutboundPerTurn, 1, 50, 8),
          maxDailyCostCNY:Math.max(0, Math.min(10000, Number(values.tokenMaxDailyCost) || 0)),
          perGroupEnabled:values.tokenPerGroupEnabled === true,
          perGroupDailyCostCNY:Math.max(0, Math.min(10000, Number(values.tokenPerGroupDailyCost) || 0)),
        } };
      writeJson(configFile, c);
      return (async () => {
        const restart = await restartBridge();
        let groupSync = null;
        try {
          const groups = await qq.wakeGroups();
          for (const group of groups) {
            await qq.setGroupWake(group.key, {
              ...group,
              mode:values.wakeMode === 'active' ? 'active' : 'diving',
              infinite:values.wakeInfinite !== false,
              batchWindowMs:num(values.wakeBatchSec, 1, 120, 6) * 1000,
              triggers:{ ...group.triggers,
                atMention:values.wakeAtMention !== false,
                nameMention:values.wakeNameMention !== false,
                question:values.wakeQuestion !== false,
                poke:values.wakePoke !== false,
                keywords:list(values.wakeKeywords),
                probability:Math.max(0, Math.min(1, Number(values.wakeProbability) || 0)),
              },
            });
          }
          groupSync = { synced:groups.length };
        } catch (error) {
          groupSync = { error:String(error?.message ?? error) };
        }
        return { saved:true, restart, groupSync };
      })();
    },
    async wakeGroups() {
      const c = config();
      const state = readJson(join(root, 'state', 'social-v2.json'), {}) ?? {};
      const defaults = c.socialV2?.wake ?? {};
      return list(c.allow?.groups).map(id => {
        const key = 'group:' + id;
        const current = state.conversations?.[key]?.wakeConfig ?? {};
        const triggers = current.triggers ?? {};
        return {
          key,
          lastWakeAt:Number(current.lastWakeAt) || 0,
          mode:current.mode === 'active' ? 'active' : 'diving',
          infinite:current.infinite !== false,
          batchWindowMs:num(current.batchWindowMs ?? defaults.batchWindowMs, 1000, 120000, 6000),
          triggers:{
            atMention:triggers.atMention !== false,
            nameMention:triggers.nameMention !== false,
            question:triggers.question !== false,
            poke:triggers.poke !== false,
            anyMessage:current.mode === 'active' || triggers.anyMessage === true,
            keywords:list(triggers.keywords).length ? list(triggers.keywords)
              : list(defaults.recommendedKeywords),
            probability:Math.max(0, Math.min(1, Number(triggers.probability ?? defaults.recommendedProbability) || 0)),
          },
        };
      }).sort((a,b) => b.lastWakeAt - a.lastWakeAt);
    },
    async setGroupWake(key, values = {}) {
      const c = config();
      const match = /^group:(\d{5,15})$/u.exec(text(key));
      if (!match || !list(c.allow?.groups).includes(match[1]))
        throw new Error('目标群不在白名单');
      const port = num(c.consolePort, 1, 65535, 3100);
      const token = consoleTokenOf(c);
      const triggers = values.triggers ?? {};
      const wakeConfig = {
        mode:values.mode === 'active' ? 'active' : 'diving',
        infinite:values.infinite !== false,
        batchWindowMs:num(values.batchWindowMs, 1000, 3600000, 6000),
        triggers:{
          atMention:triggers.atMention !== false,
          nameMention:triggers.nameMention !== false,
          question:triggers.question !== false,
          poke:triggers.poke !== false,
          anyMessage:values.mode === 'active' || triggers.anyMessage === true,
          keywords:list(triggers.keywords),
          probability:Math.max(0, Math.min(1, Number(triggers.probability) || 0)),
        },
      };
      const response = await fetch('http://127.0.0.1:' + port + '/api/socialV2/wake-config', {
        method:'POST', headers:{ 'x-console-token':token, 'content-type':'application/json' },
        body:JSON.stringify({ key, config:wakeConfig }), signal:AbortSignal.timeout(10000),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.ok === false)
        throw new Error(result?.error || ('桥设置唤醒失败：HTTP ' + response.status));
      return { saved:true };
    },
  };

  const bili = {
    read() {
      const c = config();
      const b = c.biliBridge ?? {};
      const bc = readJson(biliConfigFile, {}) ?? {};
      const cred = readJson(credentialsFile, {}) ?? {};
      return {
        values:{
          enabled:b.enabled !== false,
          memoryEnabled:b.memory?.enabled === true,
          dynamicsEnabled:b.dynamics?.enabled === true,
          dynamicsPollSec:num((b.dynamics?.pollIntervalMs ?? 180000) / 1000, 30, 86400, 180),
          shareEnabled:b.share?.enabled === true,
          shareTimes:list(b.share?.times).join(', '),
          shareGroups:list(b.share?.groups).join(', '),
          shareDaily:num(bc.quota?.shareDaily, 0, 50, 3),
          diaryEnabled:bc.diary?.enabled !== false,
          diaryPush:bc.diary?.push !== false,
          interactEnabled:bc.interact?.enabled !== false,
          maxCommentAgeDays:num(bc.interact?.maxCommentAgeDays, 1, 90, 14),
          listenComment:bc.listen?.comment !== false,
          listenDm:bc.listen?.dm === true,
          listenLive:bc.listen?.live === true,
          nightMaxVideos:num(bc.night?.maxVideos, 0, 20, 5),
          nightSkipChance:Math.max(0, Math.min(1, Number(bc.night?.skipChance) || 0.3)),
          likes:Array.isArray(bc.preferences?.like) ? bc.preferences.like.join('\n') : '',
          dislikes:Array.isArray(bc.preferences?.dislike) ? bc.preferences.dislike.join('\n') : '',
        },
        account:{ mid:text(cred.mid), name:text(cred.name),
          loggedIn:!!(text(cred.sessdata) && text(cred.bili_jct)) },
      };
    },
    write(values = {}) {
      const c = config();
      const bc = readJson(biliConfigFile, {}) ?? {};
      const b = c.biliBridge ?? {};
      c.biliBridge = { ...b,
        enabled:values.enabled !== false,
        memory:{ ...(b.memory ?? {}), enabled:values.memoryEnabled === true },
        dynamics:{ ...(b.dynamics ?? {}), enabled:values.dynamicsEnabled === true,
          pollIntervalMs:num(values.dynamicsPollSec, 30, 86400, 180) * 1000 },
        share:{ ...(b.share ?? {}), enabled:values.shareEnabled === true,
          times:list(values.shareTimes), groups:list(values.shareGroups) },
      };
      bc.quota = { ...(bc.quota ?? {}), shareDaily:num(values.shareDaily, 0, 50, 3) };
      bc.diary = { ...(bc.diary ?? {}), enabled:values.diaryEnabled !== false, push:values.diaryPush !== false };
      bc.interact = { ...(bc.interact ?? {}), enabled:values.interactEnabled !== false,
        maxCommentAgeDays:num(values.maxCommentAgeDays, 1, 90, 14) };
      bc.listen = { ...(bc.listen ?? {}), comment:values.listenComment !== false,
        dm:values.listenDm === true, live:values.listenLive === true };
      bc.night = { ...(bc.night ?? {}), maxVideos:num(values.nightMaxVideos, 0, 20, 5),
        skipChance:Math.max(0, Math.min(1, Number(values.nightSkipChance) || 0)) };
      bc.preferences = { ...(bc.preferences ?? {}),
        like:lines(values.likes), dislike:lines(values.dislikes) };
      writeJson(configFile, c);
      writeJson(biliConfigFile, bc);
      return restartBridge().then(restart => ({ saved:true, restart }));
    },
  };

  return { qq, bili, setDshUrl, ensureBridge, configFile, biliConfigFile };
}
