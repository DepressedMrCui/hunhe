// 记忆触发提示：告诉她什么时候该记、哪些内容不归记忆管。
// 只在绑定的主会话注入；探针/游戏会话永远拿到空串。
// 文案改动请同步 test/memory-hint.test.js 的 260 字上限断言。
export const memoryHintText = `【记忆】只记这三类，记的时候安静地记，别在回复里说「记下了」：
· 偏好与底线：我不吃香菜、最讨厌下雨天、不能碰脖子
· 身份与状态：胳膊受伤了、换了工作、搬家了、最近在学剪视频
· 她自己的事：我自己定的规矩、我的习惯、我答应过自己什么

【不记，交给别的渠道】
· 人的名字、称呼、关系 → 记进友人账（会自己记）
· 约定、承诺、期限 → 记进长期计划（会自己建）
· 体重、饮食、运动数据 → 长期计划的记录里已有

不确定算哪类时，就先记进记忆（宁可多记，不要漏）；
确认归属后，再把它标成已完成。`;

export const memoryHintSectionName = 'companion-gate:memory-hint';
// 排在 features(250) 与 probe(260) 之前：先立规矩，再给本轮资料。
export const memoryHintOrder = 240;

export function memoryHintEnabled(config) {
  return config?.memoryHint?.enabled !== false;
}

export function mountMemoryHint(ctx, testSessionId, config = {}) {
  ctx.systemPrompt.section({
    name: memoryHintSectionName,
    order: memoryHintOrder,
    interpolate: false,
    text({ agent, signal }) {
      if (!testSessionId || !agent || !signal || signal.aborted) return '';
      if (agent.session?.id !== testSessionId) return '';
      return memoryHintEnabled(config) ? memoryHintText : '';
    },
  });
}
