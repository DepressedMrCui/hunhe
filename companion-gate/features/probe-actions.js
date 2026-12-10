import { calendarReadName, calendarWriteName } from './calendar-tools.js';
import { creationTool } from './creation-tool.js';
import { memoryReadName, updateName } from './state-tools.js';
import { notifyToolName } from './notify-tool.js';

export const probeActions = [{
  id: 'schedule.view',
  label: '查看当前生活日程',
  audience: 'self',
  prepare({ life, whale }, state, now) {
    const query = [state.current?.activity, state.current?.detail, state.next?.activity]
      .filter(Boolean).join(' ');
    const facts = whale.search(query, now, 2);
    return {
      prompt: '内部活动：查看生活日程（只读）。不要写日程或记忆；看完用简短结果收尾，不要调用写工具。',
      text: [life.schedule(state), life.mood(state),
        ...facts.map(row => '[' + row.sourceRef + '] ' + row.text)].join('\n'),
      completed: '已查看生活日程',
    };
  },
}];

export const writableProbeActions = [
  {id:'memory.diary',label:'写一条自己的日记',audience:'self',targetType:'memory',
    prepare:() => ({prompt:'内部行动：用 companion_update 追加一条 L2 日记。可先用 companion_memory_read 翻已有日记避免重复、用 companion_calendar_read 对当天日程；以真实经历为依据，收到保存回执后收尾。'})},
  {id:'plan.arrange',label:'安排一项自己的计划',audience:'self',targetType:'plan',
    prepare:() => ({prompt:'内部行动：先看【最近对话】和当天日历，找出主人已经提到、但日历里缺失的日程事实（吃饭/出门/约定/睡觉），用 companion_calendar_write 补上；已有就跳过，不改已有计划。再按需要安排自己的计划（companion_update）。以保存回执为准。'})},
];

export const goalProbeAction = {
  id:'plan.complete',label:'核对并更新待办进度',audience:'self',targetType:'plan',
  prepare(_modules,_state,_now,goal) {
    return {
      prompt:'内部行动：核对所选待办是否确实完成。先看 action frame 的本回合当前日期时间，再按「对应事项」的日期读日历，不要读前一天；可用 companion_calendar_read 查日程进度、companion_memory_read 查记忆作为依据；只有已有明确依据时，才使用 companion_update 按给定参数标记完成。如果证据指向同一计划同一天的另一项，也可以在同一 record 的 tasks 里更新，但不要跨计划/跨日期。核对完发现今天没有需要改的记录，就明确说“已核对，无需改动”并收尾，不要为了凑回执硬写；如果已经过了事项时间但还没有完成证据，保留原进度，用 companion_notify_owner 说明已到点但还缺什么，不要标完成。需要实际提醒主人、向主人要数据，或事项还没到执行时间时，用 companion_notify_owner 给主人发一条私聊（这是唯一允许的对外出口，不能群发），发完保留原进度；不要因为发了提醒就把待办标完成。',
      text:[goal.description && '事项说明 '+goal.description.slice(0,320),
        '确认完成后使用以下 companion_update 参数',
        JSON.stringify(goal.command)].filter(Boolean).join('\n'),
    };
  },
};

// ── 动作 → 本轮工具集合（2026-12-05 定稿：读工具不设限，写工具按需给）─────
// 两次实机的授权错配都出在这张表上：
//   · turn=172 选 plan.complete，只给了 companion_update → 她先调
//     companion_calendar_read 被 guard 拒（"本探针回合未授权该工具"）；
//   · turn=183 选 plan.complete，给了 calendar_read+update，可这条待办是
//     「自查记忆关键条目有没有丢」——她必须读记忆，companion_memory_read 被拒，
//     只能按「证据不足」放弃核对、保留原进度（outcome=interrupted）。
// 结论：授权集合**只由本轮 choice.id 决定**（下表按 id 查，targetType 仅兜底），
// 同一个动作里**读工具一律放宽**（calendar_read / memory_read 都是只读、无副作用），
// 写工具与写目标按动作给。read / calendar 两个布尔值不再手写，统一由 tools 推导，
// 避免出现「flags 说能读、tools 里却没有」这种自相矛盾的授权。
const readTools = Object.freeze([calendarReadName, memoryReadName]);
// 需要落库的动作：先读（日历+记忆）再写。
const writeTools = Object.freeze([...readTools, updateName]);
// 待办/计划动作额外允许联系主人：只发当前私聊，发提醒不等于完成。
const notifyTools = Object.freeze([...writeTools, notifyToolName]);

function grant(targets, tools) {
  const list = Object.freeze([...tools]);
  return Object.freeze({
    targets:Object.freeze([...targets]),
    tools:list,
    read:list.includes(memoryReadName),
    calendar:list.includes(calendarReadName),
  });
}

export const probeActionGrants = Object.freeze({
  // 核对待办：可能要看日程、也可能要查记忆（待办本身就可能写着"核对记忆"）。
  'plan.complete':grant(['plan'],notifyTools),
  // 新建自己的待办：先翻日历/记忆避免重复，再 append。
  'plan.arrange':grant(['plan','calendar'],[...notifyTools, calendarWriteName]),
  // 写日记：先读记忆确认没写过，再 append L2。
  'memory.diary':grant(['memory'],writeTools),
  // 只看日程：探针回合给全部只读工具，不给任何写权限（探针不该改数据）。
  'schedule.view':grant([],readTools),
  // 创作和唱歌由探针直连 creation.run，不开主会话工具回合；这里只保留授权口径。
  'create.image':grant([],[creationTool]),
  'sing.owner':grant([],[creationTool]),
  'sing.group':grant([],[creationTool]),
  // 自拍/搭话由数值经济自结算（选中即入账），只有需要真发一条消息时才用 qq_send_message。
  'selfie.owner':grant([],['qq_send_message', calendarReadName]),
  'selfie.group':grant([],['qq_send_message', calendarReadName]),
  'talk.owner':grant([],['qq_send_message', calendarReadName]),
  'talk.group':grant([],['qq_send_message', calendarReadName]),
  'comfort.owner':grant([],['qq_send_message', calendarReadName]),
  'comfort.group':grant([],['qq_send_message', calendarReadName]),
  'snack.owner':grant([],['qq_send_message', calendarReadName]),
  'snack.buy':grant([],['qq_send_message', calendarReadName]),
  'voice.owner':grant([], ['companion_send_voice', calendarReadName]),
  'voice.group':grant([], ['companion_send_voice', calendarReadName]),
  'event.tell':grant([],['qq_send_message']),
});

// BUG2（2026-12-05）：schedule.view 分场景授权。
//   · 普通用户对话：看完日程常要顺手记一笔（日记/待办），给 companion_update；
//     会话路径本身已按 state.access 的 memory/plan 目标放行，这里把同一口径
//     固化成表，避免两条路径以后漂移。
//   · 探针决策/行动回合：探针不该改数据，仍用上面的 probeActionGrants（只读）；
//     被拒时的提示见 host/probe.js denialReason（"本轮只读；要改请选择 …"）。
export const chatActionGrants = Object.freeze({
  'schedule.view':grant(['memory','plan'],[...readTools, updateName]),
});
export function chatActionTools(id) {
  if (typeof id !== 'string' || !Object.hasOwn(chatActionGrants, id)) return null;
  return chatActionGrants[id];
}

/**
 * 某个动作在本回合需要的工具集合；未知动作按 targetType 兜底。
 * 兜底同样遵守「读全给、写按目标」：targetType 只决定写目标，不再顺手把读权限
 * 关掉（旧兜底 read:true / calendar:true 却只给 companion_update，schema 说能读、
 * guard 又拒，正是这次事故的形态）。
 */
export function probeActionTools(id, targetType = '') {
  if (typeof id === 'string' && Object.hasOwn(probeActionGrants, id)) return probeActionGrants[id];
  if (typeof targetType === 'string' && targetType) return grant([targetType], writeTools);
  return null;
}

