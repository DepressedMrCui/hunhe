// 探针/长期计划需要「真联系主人」时的专用出口。
//
// 2026-12-05 实机：探针选中 plan.complete「晚上催主人骑动感单车」，19:40 的
// 内部回合只能读日历/记忆/写回执，不能发 QQ；她明知道要提醒主人，也只能在
// 内部小本本里写「等有对外发言机会再提醒」。这个工具只给主人私聊发一条
// 提醒/要数据，不能群发；发完也不等于待办完成。
export const notifyToolName = 'companion_notify_owner';
const string = { type:'string' };
const DAY = 24 * 60 * 60 * 1000;

function dayKey() {
  return new Date().toLocaleDateString('en-CA', { timeZone:'Asia/Shanghai' });
}

export function mountNotifyTool(ctx, qqSend, testSessionId, actionSessionId = '') {
  if (!qqSend || typeof qqSend.sendText !== 'function') return;
  const sent = new Map();
  ctx.tools.register({
    name:notifyToolName,
    description:'只给主人发一条 QQ 私聊提醒/要数据。用于长期计划到点、需要主人现在做某件事或提供体重/运动等数据时；只能发当前绑定的主人私聊，不能群发，也不能代替完成待办。发完以返回回执为准；如果刚发过会被限流。',
    parameters:{ type:'object', properties:{ text:string }, required:['text'], additionalProperties:false },
    output:{ schema:{ type:'object', additionalProperties:true },
      render(_args, result) { return [{ type:'text', text:JSON.stringify(result) }]; } },
    async execute(input, exec) {
      exec.signal?.throwIfAborted();
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      if (!text) return { ok:false, code:'invalid_input', error:'提醒内容不能为空' };
      if ([...text].length > 500) return { ok:false, code:'invalid_input', error:'提醒最多 500 字' };
      if (!String(qqSend.conversationKey ?? '').startsWith('private:'))
        return { ok:false, code:'invalid_target', error:'当前不是主人私聊，不能发提醒' };
      const now = Date.now();
      const key = exec.agent?.session?.id ?? testSessionId;
      const previous = sent.get(key);
      const today = dayKey();
      const state = previous && previous.day === today ? previous : { day:today, count:0, at:0 };
      if (state.at && now - state.at < 60_000)
        return { ok:false, code:'rate_limited', error:'刚发过提醒，至少隔 1 分钟' };
      if (state.count >= 8)
        return { ok:false, code:'rate_limited', error:'今天提醒次数已达上限（8 次）' };
      try {
        const receipt = await qqSend.sendText(text);
        sent.set(key, { day:today, count:state.count + 1, at:now });
        return { ok:true, receipt, sentAt:now, remaining:8 - state.count - 1,
          hint:'提醒已发出；这不等于主人已经完成，待办保持原进度，等主人确认/数据回来后再更新。' };
      } catch (error) {
        return { ok:false, code:error.stateCode ?? 'send_failed', error:error.message };
      }
    },
  }, { when:({ agent }) => agent?.session?.id === testSessionId ||
    !!actionSessionId && agent?.session?.id === actionSessionId });
}
