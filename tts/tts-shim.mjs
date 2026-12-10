// 本地 TTS 兼容层：把豆包声音复刻 2.0 包成 OpenAI /v1/audio/speech
// WhaleLife 的 tts 用途要求 OpenAI 兼容协议，这里做一层转换。
// 端口 8768。失败时回落到本机 8767 的旧语音服务。
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.env.TTS_SHIM_PORT || 8768)
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// 日常对话音色：豆包B（S_LdEiwZil2），本地 edge-tts 兜底
// 语速配置默认读本目录的 voice-speed.json，可用 TTS_SPEED_FILE 指向别处。
const SPEED_FILE = process.env.TTS_SPEED_FILE || join(dirname(fileURLToPath(import.meta.url)), 'voice-speed.json')
const SPEED = (() => {
  try { return JSON.parse(readFileSync(SPEED_FILE, 'utf8')) } catch { return {} }
})()
const TEMPO = Number(SPEED.tempo) > 0.5 && Number(SPEED.tempo) <= 1.5 ? Number(SPEED.tempo) : 0.9
// 语速：-20 = 比默认慢 20%；范围 -50..100。请求里可传 speech_rate 覆盖。
const SPEECH_RATE = (() => {
  const n = Number(process.env.TTS_SPEECH_RATE ?? -20)
  return Number.isFinite(n) ? Math.max(-50, Math.min(100, Math.round(n))) : -20
})()
const DEFAULT_CONTEXT = '轻松自然的日常口吻，语速中等，尾音不要尖、别往上挑'
function styleOf(input) {
  const raw = input?.context_texts ?? input?.context ?? input?.style
  const text = Array.isArray(raw) ? raw.filter(Boolean).join('；') : String(raw ?? '')
  return text.trim().slice(0, 500)
}

function slowWav(buf) {
  if (Math.abs(TEMPO - 1) < 0.02) return buf
  const src = join(tmpdir(), `.shim-${Date.now()}.wav`)
  const dst = join(tmpdir(), `.shim-${Date.now()}-s.wav`)
  try {
    writeFileSync(src, buf)
    execFileSync(process.env.FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-i', src,
      '-filter:a', 'atempo=' + TEMPO, '-ar', '24000', '-ac', '1', dst], { timeout: 20000 })
    const out = readFileSync(dst)
    if (out.length > 1000) return out
  } catch {}
  finally { try { unlinkSync(src) } catch {}; try { unlinkSync(dst) } catch {} }
  return buf
}

const DOUBAO_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional'
const PREFERRED_SPEAKER = process.env.TTS_SPEAKER || 'S_LdEiwZil2'

const DOUBAO = (() => {
  const env = { appid: process.env.DOUBAO_APPID, access_token: process.env.DOUBAO_ACCESS_TOKEN, speaker: process.env.DOUBAO_SPEAKER, speakers: process.env.DOUBAO_SPEAKERS };
  if (env.appid && env.access_token) {
    const speakers = String(env.speakers || '').split(/[,，\s]+/).map((x) => x.trim()).filter((x) => /^S_[A-Za-z0-9]+$/.test(x));
    const voice = speakers.includes(PREFERRED_SPEAKER) ? PREFERRED_SPEAKER : (speakers[speakers.length - 1] || env.speaker);
    return { appid: env.appid, token: env.access_token, voice, speakers };
  }
  const here = fileURLToPath(new URL('.', import.meta.url));
  for (const f of [here + '豆包API.txt', here + 'doubao-api.txt', 'C:\\豆包API.txt', 'D:\\豆包API.txt']) {
    try {
      const kv = {}
      for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
        const clean = line.split('#')[0]                    // 去掉行尾注释
        const m = clean.match(/^\s*([a-zA-Z_]+)\s*=\s*(.+)$/)
        if (m) kv[m[1].toLowerCase()] = m[2].trim()
      }
      if (!kv.appid || !kv.access_token) continue
      const speakers = String(kv.speakers || '').split(/[,，\s]+/).map((x) => x.trim()).filter((x) => /^S_[A-Za-z0-9]+$/.test(x))
      const voice = speakers.includes(PREFERRED_SPEAKER) ? PREFERRED_SPEAKER : (speakers[speakers.length - 1] || kv.speaker)
      return { appid: kv.appid, token: kv.access_token, voice, speakers }
    } catch {}
  }
  return null
})()

log('豆包配置', DOUBAO ? ('appidTail=' + String(DOUBAO.appid).slice(-3) + ' voice=' + DOUBAO.voice + ' speakers=' + DOUBAO.speakers.join(',')) : 'none')

function wavDurationMs(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return 0
  let off = 12
  let byteRate = 0
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    if (id === 'fmt ' && off + 20 <= buf.length) byteRate = buf.readUInt32LE(off + 16)
    if (id === 'data') return byteRate ? Math.round((size / byteRate) * 1000) : 0
    off += 8 + size + (size % 2)
  }
  return 0
}

function fixWavHeader(buf) {  const idx = buf.indexOf('data')
  if (buf.length < 48 || buf.indexOf('RIFF') !== 0 || idx < 0) return buf
  const pcm = buf.subarray(idx + 8)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8)
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(48000, 24); h.writeUInt32LE(96000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

async function doubaoTts(text, rate = SPEECH_RATE, context = '') {
  if (!DOUBAO) return null
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch('https://openspeech.bytedance.com/api/v3/tts/unidirectional', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Api-App-Key': String(DOUBAO.appid),
          'X-Api-Access-Key': String(DOUBAO.token),
          'X-Api-Resource-Id': 'seed-icl-2.0',
          'X-Api-Request-Id': randomUUID(),
        },
        body: JSON.stringify({ user: { uid: 'whale-qqtalk' }, req_params: {
          text, speaker: DOUBAO.voice, audio_params: { format: 'wav', sample_rate: 48000, speech_rate: rate },
          context_texts: [context || DEFAULT_CONTEXT],
        } }),
        signal: AbortSignal.timeout(60000),
      })
      if (!r.ok) { log('豆包 HTTP', r.status); return null }
      const raw = await r.text()
      log('豆包响应长度', raw.length, raw.slice(0, 120).replace(/\s+/g, ' '))
      let audio = Buffer.alloc(0)
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try {
          const j = JSON.parse(line)
          if (j.data) audio = Buffer.concat([audio, Buffer.from(j.data, 'base64')])
          else log('豆包响应', JSON.stringify(j).slice(0, 160))
        } catch {}
      }
      if (audio.length > 1000) return fixWavHeader(audio)
      log('豆包无音频')
      return null
    } catch (e) {
      log('豆包失败', e?.cause?.code ?? e?.message ?? e)
      if (i < 3) await new Promise((r) => setTimeout(r, 1000 * i))
    }
  }
  return null
}

async function doubaoStream(text, res, rate = SPEECH_RATE, context = '') {
  if (!DOUBAO) return false
  let r
  try {
    r = await fetch(DOUBAO_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Api-App-Key': String(DOUBAO.appid),
        'X-Api-Access-Key': String(DOUBAO.token),
        'X-Api-Resource-Id': 'seed-icl-2.0',
        'X-Api-Request-Id': randomUUID(),
      },
      body: JSON.stringify({ user: { uid: 'whale-qqtalk' }, req_params: {
        text, speaker: DOUBAO.voice, audio_params: { format: 'pcm', sample_rate: 24000, speech_rate: rate },
        context_texts: [context || DEFAULT_CONTEXT],
      } }),
      signal: AbortSignal.timeout(60000),
    })
  } catch (e) { log('豆包流失败', e?.cause?.code ?? e?.message ?? e); return false }
  if (!r.ok || !r.body) { log('豆包流 HTTP', r.status); return false }
  res.writeHead(200, { 'content-type': 'audio/L16', 'x-sample-rate': '24000', 'cache-control': 'no-store' })
  let buf = ''
  let headerSkipped = false
  let total = 0
  try {
    for await (const part of r.body) {
      buf += Buffer.from(part).toString('latin1')
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        let j
        try { j = JSON.parse(line) } catch { continue }
        if (!j?.data) continue
        let pcm = Buffer.from(j.data, 'base64')
        if (!headerSkipped) {
          headerSkipped = true
          if (pcm.length > 44 && pcm.toString('ascii', 0, 4) === 'RIFF') {
            let off = 12
            while (off + 8 <= pcm.length) {
              const id = pcm.toString('ascii', off, off + 4)
              const size = pcm.readUInt32LE(off + 4)
              if (id === 'data') { pcm = pcm.subarray(off + 8, off + 8 + size); break }
              off += 8 + size + (size % 2)
            }
          }
        }
        if (pcm.length) { total += pcm.length; res.write(pcm) }
      }
    }
    res.end()
    log('豆包流完成', total, 'B')
    return total > 0
  } catch (e) {
    log('豆包流中断', e?.message ?? e)
    try { res.end() } catch {}
    return false
  }
}

async function localTts(text) {
  const r = await fetch('http://127.0.0.1:8767/v1/speak/file', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, voice: 'zh-CN-XiaoyiNeural', format: 'wav', sr: 24000, cache: false }),
    signal: AbortSignal.timeout(100000),
  })
  if (!r.ok) throw new Error('本地语音 HTTP ' + r.status)
  return Buffer.from(await r.arrayBuffer())
}

const json = (res, code, obj) => {
  const body = JSON.stringify(obj)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://local')
  if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, doubao: !!DOUBAO })
  if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models'))
    return json(res, 200, { object: 'list', data: [{ id: 'doubao-voice', object: 'model', owned_by: 'local' }] })
  if (req.method === 'POST' && (url.pathname === '/v1/speak/file' || url.pathname === '/speak/file')) {
    let raw = ''
    for await (const chunk of req) { raw += chunk; if (raw.length > 200000) return json(res, 413, { error: { message: 'too large' } }) }
    let input
    try { input = JSON.parse(raw) } catch { return json(res, 400, { error: { message: 'invalid json' } }) }
    const text = String(input.text ?? input.input ?? '').slice(0, 1000)
    if (!text.trim()) return json(res, 400, { error: { message: 'text required' } })
    const rate = (() => {
      const n = Number(input.speech_rate ?? input.rate ?? SPEECH_RATE)
      return Number.isFinite(n) ? Math.max(-50, Math.min(100, Math.round(n))) : SPEECH_RATE
    })()
    const context = styleOf(input)
    try {
      let wav = await doubaoTts(text, rate, context)
      if (!wav) wav = slowWav(await localTts(text))
      log('合成', text.slice(0, 20), Math.round(wav.length / 1024) + 'KB', 'rate=' + rate + ' style=' + context.length)
      res.writeHead(200, {
        'content-type': 'audio/wav',
        'content-length': wav.length,
        'x-duration-ms': String(wavDurationMs(wav)),
        'x-cached': '0',
      })
      return res.end(wav)
    } catch (e) {
      log('合成失败', e?.message ?? e)
      return json(res, 502, { error: { message: String(e?.message ?? e) } })
    }
  }
  if (req.method === 'POST' && (url.pathname === '/v1/audio/speech' || url.pathname === '/audio/speech')) {
    let raw = ''
    for await (const chunk of req) { raw += chunk; if (raw.length > 200000) return json(res, 413, { error: { message: 'too large' } }) }
    let input
    try { input = JSON.parse(raw) } catch { return json(res, 400, { error: { message: 'invalid json' } }) }
    const text = String(input.input ?? input.text ?? '').slice(0, 1000)
    if (!text.trim()) return json(res, 400, { error: { message: 'text required' } })
    const rate = (() => {
      const n = Number(input.speech_rate ?? input.rate ?? SPEECH_RATE)
      return Number.isFinite(n) ? Math.max(-50, Math.min(100, Math.round(n))) : SPEECH_RATE
    })()
    const context = styleOf(input)
    const wantPcm = String(input.response_format || '').toLowerCase() === 'pcm'
    if (wantPcm && DOUBAO) {
      const ok = await doubaoStream(text, res, rate, context)
      if (ok) return
      if (res.headersSent) { try { res.end() } catch {}; return }
    }
    try {
      let wav = await doubaoTts(text, rate, context)
      if (!wav) wav = slowWav(await localTts(text))
      log('合成', text.slice(0, 20), Math.round(wav.length / 1024) + 'KB', 'rate=' + rate + ' style=' + context.length)
      // 鲸伴这类客户端要 raw PCM16（response_format: pcm）
      if (String(input.response_format || '').toLowerCase() === 'pcm') {
        let offset = 12
        while (offset + 8 <= wav.length) {
          const id = wav.toString('ascii', offset, offset + 4)
          const size = wav.readUInt32LE(offset + 4)
          if (id === 'data') {
            const pcm = wav.subarray(offset + 8, Math.min(wav.length, offset + 8 + size))
            res.writeHead(200, { 'content-type': 'audio/L16', 'content-length': pcm.length, 'x-sample-rate': '24000' })
            return res.end(pcm)
          }
          offset += 8 + size + (size % 2)
        }
        const pcm = wav.subarray(44)
        res.writeHead(200, { 'content-type': 'audio/L16', 'content-length': pcm.length, 'x-sample-rate': '24000' })
        return res.end(pcm)
      }
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length })
      return res.end(wav)
    } catch (e) {
      log('合成失败', e?.message ?? e)
      return json(res, 502, { error: { message: String(e?.message ?? e) } })
    }
  }
  json(res, 404, { error: { message: 'not found' } })
}).listen(PORT, '127.0.0.1', () => log(`TTS shim 就绪 http://127.0.0.1:${PORT}/v1  豆包=${!!DOUBAO}`))
