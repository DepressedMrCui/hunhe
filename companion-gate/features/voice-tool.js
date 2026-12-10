// 魂核原生语音工具：文字 → 本地语音 → QQ 语音条。
// 与 SurfCore 的 qq_send_voice / voice-packs 完全分开；底层引擎见 host/voice.js。
import { voiceProfile, VOICE_RATE, VOICE_STYLE } from './state-tone.js';

export const voiceToolName = 'companion_send_voice';
const string = { type:'string' };
const DEFAULT_PROFILE = Object.freeze({ mood:50, energy:50, moodBand:'normal', energyBand:'normal',
  rate:VOICE_RATE.normal, style:VOICE_STYLE.normal });

export function mountVoiceTool(ctx, voice, qqSend, testSessionId, statePoints, sendForKey) {
  if (!voice || !qqSend || typeof qqSend.sendRecord !== 'function') return;
  const sent = new Map();

  ctx.systemPrompt?.section?.({
    name:'companion-gate:voice',
    order:265,
    interpolate:false,
    text({ agent, signal }) {
      if (!agent || signal?.aborted || agent.session?.id !== testSessionId) return '';
      if (!voice.enabled) return '';
      return '【语音】发 QQ 语音用 companion_send_voice（最多 ' +
        (voice.settings?.().maxChars ?? voice.maxChars) +
        ' 字）。语速和音调按你此刻的心情/精力自动匹配，不用自己选参数；' +
        '群里发语音时把 key 参数写成 group:群号。' +
        'SurfCore 的 qq_send_voice 已停用，不要调用它，也不要说语音功能坏了。';
    },
  });

  ctx.tools.register({
    name:voiceToolName,
    description:'用本地豆包复刻音色把一句话合成为 QQ 语音条发到当前会话。text 是你要说的话，最多 ' +
      '120 字（控制语速和情绪，不要长文）。通常几秒合成；失败就改回打字，' +
      '不要假装发过语音。这是替代 SurfCore qq_send_voice 的魂核原生工具。',
    parameters:{ type:'object', properties:{ text:string,
      key:{ type:'string', maxLength:40, description:'可选：目标会话，如 group:群号；不填则发当前会话' } },
      required:['text'], additionalProperties:false },
    output:{ schema:{ type:'object', additionalProperties:true },
      render(_args, result) { return [{ type:'text', text:JSON.stringify(result) }]; } },
    async execute(input, exec) {
      exec.signal?.throwIfAborted();
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      if (!text) return { ok:false, code:'invalid_input', error:'要说的内容是空的' };
      const now = Date.now();
      const targetKey = typeof input.key === 'string' ? input.key.trim() : '';
      const key = targetKey || exec.agent?.session?.id || testSessionId;
      const sender = targetKey
        ? (typeof sendForKey === 'function' ? sendForKey(targetKey) : null)
        : qqSend;
      if (!sender || typeof sender.sendRecord !== 'function')
        return { ok:false, code:'invalid_target', error:'目标会话不可用' };
      const today = new Date().toLocaleDateString('en-CA', { timeZone:'Asia/Shanghai' });
      const previous = sent.get(key);
      const state = previous && previous.day === today ? previous : { day:today, at:0, count:0 };
      if (state.at && now - state.at < 60_000)
        return { ok:false, code:'rate_limited', error:'刚发过语音，至少隔 1 分钟' };
      if (state.count >= 10)
        return { ok:false, code:'rate_limited', error:'今天语音次数已达上限（10 条）' };
      try {
        const points = statePoints?.() ?? {};
        const profile = voiceProfile(Number(points.mood ?? 50), Number(points.energy ?? 50)) ?? DEFAULT_PROFILE;
        const audio = await voice.synthesize(text, { speechRate:profile.rate, style:profile.style });
        const receipt = await sender.sendRecord(audio.path);
        sent.set(key, { day:today, at:now, count:state.count + 1 });
        // 工具输出必须是 lossless JSON：不要带 undefined/NaN。
        const result = { ok:true, engine:String(audio.engine ?? 'unknown'),
          durationMs:Number.isFinite(audio.durationMs) ? Math.round(audio.durationMs) : 0,
          voice:profile, receipt };
        return JSON.parse(JSON.stringify(result));
      } catch (error) {
        return { ok:false, code:error.code ?? 'voice_failed', error:error.message };
      }
    },
  }, { when:({ agent }) => agent?.session?.id === testSessionId });
}
