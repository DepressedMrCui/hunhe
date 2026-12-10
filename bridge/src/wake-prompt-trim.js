/**
 * 二代唤醒提示词的退役段过滤器。
 *
 * 背景：这些段（等特定的人 / 等待与收尾 / 沉睡前观察 / 对话收尾 / 黑话学习 /
 * 图里可能有你自己 / 拍一拍 / 提问分类 / 操作即动作 / 群聊不是客服队列 /
 * 保持主体性 / 该说·不该说 / 首答前 / 等下文 / 回复后 / 必须·沉睡前 /
 * 记忆卫生 / 学习群友策略 / 不要当群管家）原本由 surfcore 侧注入。
 * 人格卡（agent preset）里已经删掉；这里再守一道：只要唤醒提示词拼进来的
 * 文本里还带这些标题，就在 `buildWakePromptV2` 之前整段剥掉，避免人格卡
 * 被回填旧版内容时又把这些规则带回来。
 *
 * 只做“删段”，不改写其余文本；【表情包】【表情匹配】【偷图收藏】【发语音】
 * 【分条与节奏】【引用与点名】【合并转发】等段落保持原样。
 */

/** 退役段标题（不含书名号；匹配时按前缀，兼容「（可选）」等后缀）。 */
export const RETIRED_WAKE_SECTIONS = Object.freeze([
  '等特定的人',
  '等待与收尾',
  '沉睡前观察',
  '对话收尾',
  '黑话学习',
  '图里可能有你自己',
  '拍一拍',
  '提问分类',
  '操作即动作',
  '群聊不是客服队列',
  '保持主体性',
  '该说/不该说',
  '首答前',
  '等下文',
  '回复后',
  '必须・沉睡前',
  '记忆卫生',
  '学习群友策略',
  '不要当群管家',
]);

// 实际人格卡里的容器标题是【等、回与沉睡前观察】；删掉它的四个子段后容器
// 本身已无内容，必须一起删，否则会留下孤零零的标题。倒序匹配，长标题优先。
const TITLE_PREFIXES = [
  '【等、回与沉睡前观察',
  ...RETIRED_WAKE_SECTIONS.map((title) => '【' + title),
].sort((a, b) => b.length - a.length);

/**
 * 找下一个“保留段”的标题位置：跳过所有退役标题（含容器标题）。
 * @param {string} text 提示词
 * @param {number} from 搜索起点
 * @returns {number} `【` 的下标；没有保留段时返回 -1
 */
function nextKeptSection(text, from) {
  let index = text.indexOf('【', from);
  while (index !== -1 && TITLE_PREFIXES.some((prefix) => text.startsWith(prefix, index))) {
    index = text.indexOf('【', index + 1);
  }
  return index;
}

/**
 * 从提示词正文里剥掉退役段。
 *
 * DSH 的 agent preset 用 YAML 折叠块（`>-`）写人格正文，换行在渲染时变成
 * 空格，所以不能按行删。这里按「标题 → 下一个保留段标题」切段：退役段、
 * 以及夹在中间的其他退役段一起消失；编号列表里的行内段只消失到下一个
 * 保留段，最后清掉切段留下的孤立编号（`6.`）。
 * @param {string} text 原始提示词
 * @returns {string} 过滤后的提示词
 */
export function stripRetiredSections(text) {
  if (typeof text !== 'string' || text === '') return '';
  let out = text;
  for (let guard = 0; guard < 200; guard += 1) {
    let hit = false;
    for (const prefix of TITLE_PREFIXES) {
      const start = out.indexOf(prefix);
      if (start === -1) continue;
      const next = nextKeptSection(out, start + prefix.length);
      out = next === -1 ? out.slice(0, start) : out.slice(0, start) + out.slice(next);
      hit = true;
      break;
    }
    if (!hit) break;
  }
  // 切段后残留的孤立编号（如 “6. 7. 8.”）与多余空格。
  out = out.replace(/(?:^|\s)\d+\.\s*(?=\d+\.\s|【|$)/gu, ' ');
  out = out.replace(/[ \t]{2,}/gu, ' ');
  out = out.replace(/\s+([，。；、])/gu, '$1');
  return out.replace(/\n{3,}/gu, '\n\n').trim();
}
