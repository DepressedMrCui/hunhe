import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import {speechConfig,synthesizeDoubao} from './doubao-speech.js';
import { releasePath } from './release-paths.js';

// 魂核原生语音：不经过 SurfCore 的 qq_send_voice / voice-packs。
//
// 引擎：
//   auto   —— 优先本机 voxd（127.0.0.1:8765，GPT-SoVITS / 本地语音包），
//              没起来就退回 Windows SAPI，保证“至少能出声”。
//   voxd   —— POST /v1/speak/file，返回 wav（本地语音包）。
//   sapi   —— Windows System.Speech 本地合成，零依赖。
//
// 首次 voxd/GSV 会热机；mount 后异步 warmup，并可按 keepWarmMs 定时保活。
const DAY = 24 * 60 * 60 * 1000;

function sha1(value) {
  return createHash('sha1').update(String(value)).digest('hex');
}

function parseWavDuration(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return 0;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let off = 12;
  let byteRate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 20 <= buf.length) byteRate = buf.readUInt32LE(off + 16);
    if (id === 'data') {
      if (!byteRate || !size) return 0;
      return Math.round((size / byteRate) * 1000);
    }
    off += 8 + size + (size % 2);
  }
  return 0;
}

function wavFromPcm(pcm, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function runPowerShell(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('SAPI 合成超时')); }, timeoutMs);
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error('SAPI 合成失败：' + stderr.trim().slice(0, 300)));
    });
  });
}

export function openVoice(config = {}) {
  const cfg = config.voice ?? {};
  let direct;
  try { direct = speechConfig(); } catch {}
  const nativeDoubao = () => direct && doubaoUrl === 'http://127.0.0.1:8768';
  let enabled = cfg.enabled !== false;
  let spontaneous = cfg.spontaneous === true;
  let engine = String(cfg.engine ?? 'auto');
  let baseUrl = String(cfg.baseUrl ?? 'http://127.0.0.1:8765').replace(/\/+$/u, '');
  let doubaoUrl = String(cfg.doubaoUrl ?? 'http://127.0.0.1:8768').replace(/\/+$/u, '');
  let doubaoVoice = String(cfg.doubaoVoice ?? 'doubao');
  let doubaoRate = Number.isFinite(Number(cfg.doubaoRate)) ? Math.max(-50, Math.min(100, Math.round(Number(cfg.doubaoRate)))) : -20;
  const rvcBaseUrl = String(cfg.rvcBaseUrl ?? 'http://127.0.0.1:7868').replace(/\/+$/u, '');
  const rvcVoiceId = String(cfg.rvcVoiceId ?? 'feiyu40k');
  const indexPackage = String(cfg.indexPackage ?? '').replace(/\/+$/u, '');
  const indexBaseUrl = String(cfg.indexUrl ?? 'http://127.0.0.1:8780').replace(/\/+$/u, '');
  const indexRef = String(cfg.indexRef ?? join(indexPackage, 'refs', 'ref_b_8s.wav'));
  const indexPython = cfg.indexPython ?? join(indexPackage, 'app', 'index-tts', '.venv', 'Scripts', 'python.exe');
  const indexScript = join(indexPackage, 'tools', 'hunhe_tts_server.py');
  const indexTimeoutMs = Math.max(60_000, Number(cfg.indexTimeoutMs) || 300_000);
  const autoStart = cfg.autoStart !== false;
  const character = String(cfg.character ?? 'xiaoyu');
  const voiceId = String(cfg.voice ?? '');
  let maxChars = Math.max(1, Math.min(500, Number(cfg.maxChars) || 120));
  let timeoutMs = Math.max(5000, Number(cfg.timeoutMs) || 120_000);
  const keepWarmMs = Math.max(0, Number(cfg.keepWarmMs) || 600_000);
  const outDir = cfg.outDir ?? join(config.stateDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'companion-gate-test'), 'voice');
  mkdirSync(outDir, { recursive: true });

  let probe = { at:0, ok:false };
  async function voxdReady(force = false) {
    if (!force && Date.now() - probe.at < 30_000) return probe.ok;
    try {
      const response = await fetch(baseUrl + '/v1/health', { signal:AbortSignal.timeout(1500) });
      const body = await response.json().catch(() => null);
      probe = { at:Date.now(), ok:response.ok && body?.ok === true };
    } catch { probe = { at:Date.now(), ok:false }; }
    return probe.ok;
  }

  function sapi(text) {
    const out = join(outDir, 'sapi-' + randomUUID() + '.wav');
    const script = join(tmpdir(), 'hunhe-sapi-' + randomUUID() + '.ps1');
    const textFile = out + '.txt';
    writeFileSync(textFile, String(text), 'utf8');
    writeFileSync(script, [
      'param([string]$Out,[string]$TextFile)',
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      "$zh = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'zh-*' } | Select-Object -First 1",
      'if ($zh) { $s.SelectVoice($zh.VoiceInfo.Name) }',
      '$s.Rate = 0',
      '$s.SetOutputToWaveFile($Out)',
      '$s.Speak([System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8))',
      '$s.Dispose()',
    ].join('\r\n'), 'utf8');
    return runPowerShell(['-File', script, '-Out', out, '-TextFile', textFile], timeoutMs)
      .finally(() => {
        try { unlinkSync(textFile); } catch {}
        try { unlinkSync(script); } catch {}
      }).then(() => {
        if (!existsSync(out) || statSync(out).size <= 44) throw new Error('SAPI 返回了空音频');
        return { path:out, durationMs:parseWavDuration(readFileSync(out)), engine:'sapi', cached:false };
      });
  }

  async function voxd(text) {
    const body = { text, character, format:'wav', sr:24000, cache:true, split:'none' };
    if (voiceId) body.voice = voiceId;
    let response;
    try {
      response = await fetch(baseUrl + '/v1/speak/file', {
        method:'POST', headers:{ 'content-type':'application/json' },
        body:JSON.stringify(body), signal:AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error('本地语音服务没起来（voxd ' + baseUrl + '）：' + error.message);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error('本地语音服务返回 ' + response.status + (detail ? '：' + detail.slice(0, 300) : ''));
    }
    let bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length <= 4) throw new Error('本地语音服务返回了空音频');
    if (bytes.toString('ascii', 0, 4) !== 'RIFF') bytes = wavFromPcm(bytes, 24000);
    const path = join(outDir, 'voxd-' + sha1(text + '|' + character + '|' + voiceId) + '.wav');
    const tmp = path + '.' + process.pid + '.tmp';
    writeFileSync(tmp, bytes);
    renameSync(tmp, path);
    const duration = Number(response.headers.get('x-duration-ms')) || parseWavDuration(bytes);
    return { path, durationMs:duration, engine:'voxd', cached:response.headers.get('x-cached') === '1' };
  }

  async function indexReady(force = false) {
    if (!force && Date.now() - probe.at < 30_000 && probe.index !== undefined) return probe.index;
    try {
      const response = await fetch(indexBaseUrl + '/health', { signal:AbortSignal.timeout(2000) });
      const body = await response.json().catch(() => null);
      probe.index = response.ok && body?.ok === true;
    } catch { probe.index = false; }
    probe.at = Date.now();
    return probe.index;
  }

  let indexStarting = null;
  async function ensureIndex() {
    if (await indexReady(true)) return true;
    if (!autoStart) return false;
    if (!existsSync(indexPython) || !existsSync(indexScript)) return false;
    if (indexStarting) return indexStarting;
    indexStarting = (async () => {
      try {
        const child = spawn(indexPython, [indexScript, '--port', new URL(indexBaseUrl).port || '8780', '--warm'], {
          cwd:indexPackage, detached:true, windowsHide:true, stdio:'ignore',
        });
        child.unref();
      } catch { return false; }
      const deadline = Date.now() + indexTimeoutMs;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (await indexReady(true)) return true;
      }
      return false;
    })().finally(() => { indexStarting = null; });
    return indexStarting;
  }

  async function indexTts(text) {
    if (!(await ensureIndex()) && !(await indexReady(true)))
      throw new Error('IndexTTS 服务没起来（' + indexBaseUrl + '）');
    const response = await fetch(indexBaseUrl + '/say', {
      method:'POST', headers:{ 'content-type':'application/json' },
      body:JSON.stringify({ text, ref:indexRef }),
      signal:AbortSignal.timeout(indexTimeoutMs),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error('IndexTTS 返回 ' + response.status + (detail ? '：' + detail.slice(0, 300) : ''));
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length <= 44 || bytes.toString('ascii', 0, 4) !== 'RIFF')
      throw new Error('IndexTTS 返回了空音频');
    const path = join(outDir, 'index-' + sha1(text + '|' + indexRef) + '.wav');
    const tmp = path + '.' + process.pid + '.tmp';
    writeFileSync(tmp, bytes);
    renameSync(tmp, path);
    return { path, durationMs:Number(response.headers.get('x-duration-ms')) || parseWavDuration(bytes),
      engine:'index-tts', cached:false };
  }

  async function rvcNext(text) {
    // RVC Next WebUI：先用 SAPI 出底音，再 POST /api/v1/convert 换声。
    const base = await sapi(text);
    const submit = await fetch(rvcBaseUrl + '/api/v1/convert', {
      method:'POST', headers:{ 'content-type':'application/json' },
      body:JSON.stringify({
        inputs:[{ kind:'path', path:base.path }],
        voice_id:rvcVoiceId,
        output_format:'wav',
        params:{ speaker_id:0, pitch:0, formant:0, f0_method:'rmvpe', index_rate:0.75,
          protect:0.33, rms_mix_rate:0.25, unvoiced:'protect', f0_high_register:'off',
          f0_ceiling:1250, autotune:0, auto_pitch:'off', auto_pitch_target:0 },
      }),
      signal:AbortSignal.timeout(timeoutMs),
    });
    if (!submit.ok) throw new Error('RVC 转换提交失败：HTTP ' + submit.status);
    let job = await submit.json();
    const deadline = Date.now() + timeoutMs;
    while (!['completed','failed','cancelled','interrupted'].includes(job?.state)) {
      if (Date.now() >= deadline) throw new Error('RVC 转换超时');
      await new Promise(resolve => setTimeout(resolve, 800));
      const poll = await fetch(rvcBaseUrl + '/api/v1/jobs/' + encodeURIComponent(job.id),
        { signal:AbortSignal.timeout(15_000) });
      if (!poll.ok) throw new Error('RVC 任务查询失败：HTTP ' + poll.status);
      job = await poll.json();
    }
    if (job.state !== 'completed') throw new Error('RVC 转换失败：' + (job.error?.message ?? job.state));
    const raw = job.result?.outputs?.[0];
    const path = typeof raw === 'string' ? raw : raw?.path;
    if (!path || !existsSync(path)) throw new Error('RVC 没有返回可发送的音频');
    return { path, durationMs:parseWavDuration(readFileSync(path)), engine:'rvc-next', cached:false };
  }

  async function doubaoReady(force = false) {
    if (nativeDoubao()) return true;
    if (!force && Date.now() - probe.at < 30_000 && probe.doubao !== undefined) return probe.doubao;
    try {
      const response = await fetch(doubaoUrl + '/health', { signal:AbortSignal.timeout(1500) });
      const body = await response.json().catch(() => null);
      probe.doubao = response.ok && body?.ok === true && body.doubao !== false;
    } catch { probe.doubao = false; }
    return probe.doubao;
  }

  let shimStarting = null;
  async function ensureDoubao() {
    if (await doubaoReady(true)) return true;
    if (shimStarting) return shimStarting;
    const shim = String(cfg.doubaoShim ?? releasePath('tts', 'tts-shim.mjs'));
    if (!autoStart || !existsSync(shim)) return false;
    shimStarting = (async () => {
      try {
        const child = spawn(process.env.DSH_NODE_EXECUTABLE || process.execPath, [shim], {
          cwd:dirname(shim), detached:true, stdio:'ignore', windowsHide:true,
        });
        child.unref();
      } catch { return false; }
      for (let i = 0; i < 30; i += 1) {
        await new Promise(resolve => setTimeout(resolve, 500));
        if (await doubaoReady(true)) return true;
      }
      return false;
    })().finally(() => { shimStarting = null; });
    return shimStarting;
  }

  async function doubao(text, options = {}) {
    if (!(await ensureDoubao()))
      throw new Error('豆包语音服务没起来（' + doubaoUrl + '），自动拉起失败');
    const rate = Number.isFinite(Number(options.speechRate))
      ? Math.max(-50, Math.min(100, Math.round(Number(options.speechRate)))) : doubaoRate;
    const style = String(options.style ?? '').trim();
    if (nativeDoubao()) {
      const pcm = await synthesizeDoubao(direct,doubaoVoice,text,rate,style,timeoutMs);
      const path = join(outDir,'doubao-'+randomUUID()+'.wav');
      writeFileSync(path,wavFromPcm(pcm),{flag:'wx'});
      return {path,durationMs:Math.round(pcm.length/48),engine:'doubao',cached:false,rate};
    }
    let response;
    try {
      response = await fetch(doubaoUrl + '/v1/audio/speech', {
        method:'POST', headers:{ 'content-type':'application/json' },
        body:JSON.stringify({ model:'doubao', input:text, voice:doubaoVoice, response_format:'wav',
          speech_rate:rate, speed:1, ...(style ? { context_texts:[style] } : {}) }),
        signal:AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error('豆包语音服务没起来（' + doubaoUrl + '）：' + error.message);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error('豆包语音返回 ' + response.status + (detail ? '：' + detail.slice(0, 300) : ''));
    }
    let bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length <= 44) throw new Error('豆包语音返回了空音频');
    if (bytes.toString('ascii', 0, 4) !== 'RIFF') bytes = wavFromPcm(bytes, 24000);
    const path = join(outDir, 'doubao-' + sha1(text + '|' + doubaoVoice + '|' + rate + '|' + style) + '.wav');
    const tmp = path + '.' + process.pid + '.tmp';
    writeFileSync(tmp, bytes);
    renameSync(tmp, path);
    return { path, durationMs:parseWavDuration(bytes), engine:'doubao', cached:false, rate, style };
  }

  async function synthesize(text, options = {}) {
    if (!enabled) throw new Error('语音已关闭');
    const say = String(text ?? '').trim();
    if (!say) throw new Error('要说的内容是空的');
    if ([...say].length > maxChars) throw new Error('语音最多 ' + maxChars + ' 字');
    if (engine === 'sapi') return sapi(say);
    if (engine === 'voxd') return voxd(say);
    if (engine === 'doubao') return doubao(say, options);
    if (engine === 'index-tts') return indexTts(say);
    if (engine === 'rvc-next') return rvcNext(say);
    // auto：豆包复刻音色优先（快、就是她的声音），不可用再走 IndexTTS / voxd / SAPI。
    if (await doubaoReady()) {
      try { return await doubao(say, options); } catch { /* 落到本地引擎 */ }
    }
    try {
      if (await ensureIndex()) return await indexTts(say);
    } catch { /* 落到 voxd / SAPI */ }
    if (await indexReady()) return indexTts(say);
    if (await voxdReady()) {
      try { return await voxd(say); } catch { /* voxd 在线但引擎坏了：退回系统语音，至少能出声 */ }
    }
    return sapi(say);
  }

  function settings() {
    return { enabled, spontaneous, engine, baseUrl, doubaoUrl, doubaoVoice, doubaoRate, maxChars, timeoutMs };
  }

  function configure(values = {}) {
    const next = values?.voice ?? values ?? {};
    if (typeof next.enabled === 'boolean') enabled = next.enabled;
    if (typeof next.spontaneous === 'boolean') spontaneous = next.spontaneous;
    if (next.engine) engine = String(next.engine);
    if (next.baseUrl) baseUrl = String(next.baseUrl).replace(/\/+$/u, '');
    if (next.doubaoUrl) doubaoUrl = String(next.doubaoUrl).replace(/\/+$/u, '');
    if (next.doubaoVoice) doubaoVoice = String(next.doubaoVoice);
    if (Number.isFinite(Number(next.doubaoRate)))
      doubaoRate = Math.max(-50, Math.min(100, Math.round(Number(next.doubaoRate))));
    if (Number.isFinite(Number(next.maxChars)))
      maxChars = Math.max(1, Math.min(500, Math.round(Number(next.maxChars))));
    if (Number.isFinite(Number(next.timeoutMs)))
      timeoutMs = Math.max(5000, Math.round(Number(next.timeoutMs)));
    probe = { at:0, ok:false };
    return settings();
  }

  let warming = null;
  function warmup() {
    if (!enabled || engine === 'sapi') return Promise.resolve({ skipped:true });
    if (warming) return warming;
    warming = (async () => {
      if (!(await voxdReady(true))) return { skipped:true, reason:'voxd-offline' };
      try {
        const result = await synthesize('嗯');
        probe = { at:Date.now(), ok:true };
        return { ok:true, engine:result.engine, durationMs:result.durationMs };
      } catch (error) {
        return { ok:false, error:error.message };
      } finally { warming = null; }
    })();
    return warming;
  }

  let timer = null;
  if (enabled && keepWarmMs > 0 && engine !== 'sapi') {
    timer = setInterval(() => { void warmup().catch(() => {}); }, keepWarmMs);
    timer.unref?.();
  }

  return {
    enabled, engine, baseUrl, doubaoUrl, character, maxChars, outDir,
    synthesize, warmup, voxdReady, doubaoReady, settings, configure,
    directInfo:()=>direct?{count:direct.voices.length,defaultIndex:direct.defaultIndex}:null,
    async ready(){
      if (!enabled) return false;
      if (engine === 'doubao') return await doubaoReady(true) || (autoStart && existsSync(cfg.doubaoShim ?? releasePath('tts','tts-shim.mjs')));
      if (engine === 'voxd') return voxdReady(true);
      if (engine === 'index-tts') return await indexReady(true) || (autoStart && existsSync(indexPython) && existsSync(indexScript));
      if (engine === 'sapi') return process.platform === 'win32';
      return engine === 'auto' || engine === 'rvc-next';
    },
    status: async () => ({ enabled, engine, baseUrl, doubaoUrl, character, maxChars,
      voxd:await voxdReady(), doubao:await doubaoReady() }),
    dispose() { if (timer) clearInterval(timer); timer = null; },
  };
}

export { parseWavDuration, wavFromPcm };
