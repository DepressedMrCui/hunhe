import { readFileSync } from 'node:fs';
import { openState } from '../providers/state.js';
import { activityMode } from '../features/schedule-mood.js';
import { actionTable, economyLine, isEconomyAction } from './economy.js';
import { energyTier, moodTier } from '../features/state-tone.js';

const template = readFileSync(new URL('../探针第一轮提示词模板.txt',import.meta.url),'utf8').trim();
const minute = 60_000;
const limit = n => Math.max(0,Math.min(100,n));
const signed = n => Number.isFinite(n) ? (n >= 0 ? '+' : '') + n : '未知';

// 主动搭话的时段额度：早 05–11、午 12–17、晚 18–04。
function slotOf(at, zone = 'Asia/Shanghai') {
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone:zone, hour:'2-digit', hour12:false,
  }).format(new Date(at)));
  return hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 18 ? 'afternoon' : 'evening';
}
function hourOf(at, zone = 'Asia/Shanghai') {
  return Number(new Intl.DateTimeFormat('en-GB', {
    timeZone:zone, hour:'2-digit', hour12:false,
  }).format(new Date(at)));
}
const historyLabel = {
  selecting:'等待决定',reserved:'已预留额度',waiting:'已等待',resting:'休息中',done:'已完成',
  accepted:'任务已受理',failed:'执行失败',partial:'部分完成（已提醒/待数据）',checked:'已核对（无需改动）',cancelled:'已中断',invalid:'选择未生效',unknown:'待核对',
};
// 状态词统一走 features/state-tone.js：心情三档（低落/正常/亢奋）、
// 精力三档（疲惫/正常/旺盛）。游戏块和主会话动态状态共用同一套阈值。
const formatters = new Map();
const safeText = (text,max=48) => [...String(text ?? '').replace(/[\r\n\t【】|｜{}]/gu,' ').trim()].slice(0,max).join('');
export function gameTime(at,zone) {
  if (!formatters.has(zone)) formatters.set(zone,new Intl.DateTimeFormat('sv-SE',{
    timeZone:zone,dateStyle:'short',timeStyle:'short',
  }));
  return formatters.get(zone).format(at);
}
export function gamePoints(state) {
  return {mood:Math.round(state.mood.valence*50+50),energy:Math.round(state.energy)};
}
export function chooseGameAction(text,actions) {
  if (typeof text !== 'string' || text.length > 256) return null;
  let value;
  try { value=JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1)
    return null;
  return typeof value.choice === 'string' ? actions.find(action => action.id === value.choice) ?? null : null;
}

export function canRest(life,periodMs,minMs) {
  return Number.isFinite(life.remaining) && life.remaining*minute >= periodMs && periodMs >= minMs &&
    !['live','commute','work'].includes(activityMode(life.current?.activity));
}

export function gameOptions(menu,life,periodMs,minRestMs,{blocked = [],reward,goal,economy,event} = {}) {
  const benefits = {'schedule.view':'查看当前与后续日程','memory.diary':'新增 1 条日记',
    'plan.arrange':'新增 1 项计划','plan.complete':'确认后推进原事项'};
  const actions = menu.filter(action => action.id !== 'plan.complete' || goal).map(action => ({
    id:action.id,label:action.label,kind:action.kind,duration:action.kind ? '后台任务' : '一次提交',
    remaining:action.remaining,limit:action.limit,reset:action.kind ? '次日 00:00' : '',
    delta:[0,0],benefit:action.kind ? '获得作品' : benefits[action.id],
    receipt:action.kind ? '文件保存后完成' : action.id === 'schedule.view' ? '主会话返回结果' : '保存成功',
    goal:action.id === 'plan.complete' ? goal : undefined,
  }));
  // 随机事件交流：这是本轮优先项，不占经济次数；选中后由主会话决定怎么说。
  if (event) actions.unshift({id:'event.tell',label:'跟主人说刚才的事',duration:'一次提交',
    delta:[0,0],benefit:'把随机事件告诉主人',receipt:'消息发送成功才完成',
    audience:'owner',event:true});
  // 数值经济：候选从 data/actions.json 生成，每项带 [心情, 精力] 真实 delta；
  // 限额用完/时段不符的项在 economyCandidates() 里已经消失；idle 永远可选，放在最后。
  const economyRows = economy?.open && economy.probe?.enabled !== false ? economy.actions ?? [] : [];
  for (const action of economyRows.filter(row => row.id !== 'idle'))
    actions.push({id:action.id,label:action.label,duration:'一次提交',remaining:action.remaining,
      limit:action.limit,reset:action.reset ?? '次日 00:00',delta:[action.mood,action.energy],
      benefit:'经济行动',receipt:'选择后按 delta 入账',economy:true,audience:action.audience});
  const idle = economyRows.find(row => row.id === 'idle');
  const excluded = blocked.map(({label,reason,until}) => ({label,reason,until}));
  if ([...actions,...blocked].some(action => action.kind)) {
    for (const action of actions.filter(action => action.kind)) action.receipt += '，受理先记待完成';
  }
  if (canRest(life,periodMs,minRestMs) && (reward?.energy > 0 || reward?.mood > 0)) {
    actions.push({id:'rest',label:'休息',duration:Math.ceil(periodMs/minute)+' 分钟',
      delta:[reward.mood,reward.energy],benefit:'休息恢复',receipt:'实际休满结算'});
  } else {
    excluded.unshift({label:'休息恢复',reason:canRest(life,periodMs,minRestMs)
      ? '预估收益为 0，已达休息恢复条件的上限' : '固定活动或连续可用时间不足',
    until:canRest(life,periodMs,minRestMs) ? '下一心跳复查精力与额度' : '有足够的空闲时段'});
  }
  actions.push({id:'wait',label:'等待',duration:'到比较时点',delta:[0,0],benefit:'无',receipt:'到下一心跳'});
  if (idle) actions.push({id:'idle',label:idle.label,duration:'一次提交',remaining:idle.remaining,
    limit:idle.limit,reset:idle.reset ?? '次日 00:00',delta:[idle.mood,idle.energy],
    benefit:'什么都不做',receipt:'选择后按 delta 入账',economy:true,always:true});
  return {actions,blocked:excluded};
}

export function formatGameRound(round) {
  // limits 仍由调用方传入（restReward / pressure 用它做目标上限），但注入块不再展示
  // 下限与目标区间：只给当前点数的状态词，见 healthWord()。
  const {id,at,nextAt,life,future,actions,blocked = [],goals = [],history = [],pending = [],economy,event} = round;
  const start = gamePoints(life), end = gamePoints(future);
  const time = at => gameTime(at,life.zone);
  const actionLines = actions.map(action => {
    const [mood,energy] = action.delta;
    const quota = action.limit === undefined ? '不限'
      : '剩余 '+action.remaining+'/'+action.limit+'（已用 '+(action.limit-action.remaining)+'）' +
        (action.reset ? '，'+action.reset : '');
    return [action.id,safeText(action.label),action.duration,quota,signed(mood)+'／'+signed(energy),
      limit(end.mood+mood)+'／'+limit(end.energy+energy),safeText(action.benefit),safeText(action.receipt),
      action.goal ? '对应事项 '+safeText(action.goal.title ?? action.goal,50) : ''].filter(Boolean).join('｜');
  });
  const historyLines = history.map(row => {
    const changes = key => row.before[key]+'→'+row.after[key]+'（'+signed(row.after[key]-row.before[key])+'）';
    const realized = row.settledAction ? row.settledAction.map(signed).join('／') : '待结算';
    const result = (historyLabel[row.boundaryStatus] ?? row.boundaryStatus)+' '+safeText(row.late ? '后续 '+row.late : row.result ?? '');
    return [time(row.at)+'–'+time(row.nextAt),row.choice || '无',result,changes('mood'),changes('energy'),realized,
      row.late ? '本轮推进待对照后续回执' : row.goalImpact ?? '无'].join('｜');
  });
  const offsetChange = key => Math.round((future.offsets?.[key] ?? 0)-(life.offsets?.[key] ?? 0));
  const pressureChange = key => Math.round((life.pressure?.[key] ?? 0)-(future.pressure?.[key] ?? 0));
  const totalMood = end.mood-start.mood, totalEnergy = end.energy-start.energy;
  const rows = {
    '心跳编号':id,'当地日期时间与时区':time(at)+' '+life.zone,'下个心跳的预计时间':time(nextAt),
    '分钟':Math.ceil((nextAt-at)/minute),'活动':safeText(life.current?.activity ?? '自由时间'),
    '时间':life.current?.end ?? life.next?.start ?? '当日 24:00',
    '活动或无':safeText(life.next?.activity ?? '无'),'时间或无':life.next?.start ?? '无',
    '当前心情':start.mood,'心情状态':moodTier(start.mood)?.label ?? '未知',
    '当前精力':start.energy,'精力状态':energyTier(start.energy)?.label ?? '未知',
    '预测心情':end.mood,'预测精力':end.energy,
  };
  let elapsedFields = 0;
  const text = template.replace(/\{\{([^}]+)\}\}/gu,(_match,key) => {
    if (key === '分钟') return ++elapsedFields === 1 ? rows[key] : life.remaining;
    if (key.startsWith('每行：事项')) return goals.slice(0,3).map(goal => typeof goal === 'string' ? safeText(goal,90) :
      [safeText(goal.title,48),safeText(goal.deadline,22),goal.progress,goal.timing,
        actions.some(action => action.goal?.key === goal.key) ? '可核对进度' : '等待可操作时段'].filter(Boolean).join('｜')).join('\n') || '无';
    if (key.startsWith('每行：变化来源')) {
      const baseline = time(at)+'–'+time(nextAt)+'｜日程及边界 '+signed(totalMood-offsetChange('mood')-pressureChange('mood'))+'／'+
        signed(totalEnergy-offsetChange('energy')-pressureChange('energy'))+'｜既有反馈回落 '+signed(offsetChange('mood'))+'／'+signed(offsetChange('energy'));
      if (!life.pressure && !future.pressure) return baseline;
      const changes = (future.pressure?.lines ?? []).map(row => {
        const previous = life.pressure?.lines.find(item => item.key === row.key);
        return {...row,dm:Math.round((previous?.mood ?? 0)-row.mood),de:Math.round((previous?.energy ?? 0)-row.energy)};
      }).filter(row => row.dm || row.de);
      const detail = changes.map(row => row.label+' '+signed(row.dm)+'／'+signed(row.de)).join('、');
      const next = life.pressure?.lines.filter(row => row.nextAt > at).sort((a,b) => a.nextAt-b.nextAt)[0];
      return baseline+'\n周期扣分及恢复净影响 '+signed(pressureChange('mood'))+'／'+signed(pressureChange('energy'))+
        (detail ? '｜总上限前各项变化 '+detail : '')+(next ? '｜下一项 '+next.label+' '+time(next.nextAt) : '');
    }
    if (key.startsWith('未决事项')) return pending.slice(0,3).map(row => safeText(row,82)).join('\n') || '无';
    if (key.startsWith('每行：候选ID')) return actionLines.join('\n');
    if (key.startsWith('每行：动作')) return blocked.slice(0,6).map(row =>
      (typeof row === 'string' ? row.split(/[｜|]/u) : [row.label,row.reason,row.until])
        .map((field,index) => safeText(field,index === 1 ? 55 : 36)).filter(Boolean).join('｜')).join('\n') || '无';
    if (key.startsWith('每行：时段')) return historyLines.join('\n') || '无';
    if (key.startsWith('受理未完成')) return '';
    return rows[key] ?? '未知';
  }).trim();
  // 经济注入行：今日剩余额度、每项 delta、下回合预测（本时衰减速率 + 交流 CD 状态）。
  // 模板本身不改；行插在状态行（「心情 …/100（状态）」+「<40 疲惫 …」图例）之后，
  // 没有模板锚点时追加到块尾。
  const eco = economy ? economyLine(economy, {table:economy.table ?? actionTable()}) : '';
  const eventLine = event
    ? '【随机事件】' + safeText(event.kind ?? '',4) + '｜' + safeText(event.tag ?? '',20) + '｜' +
      safeText(event.text ?? '',80) + '。本轮优先选 event.tell，先跟主人说这件事；好事坏事都照实说，不要解释系统。'
    : '';
  if (!eco) return [text,eventLine].filter(Boolean).join('\n');
  const lines = text.split('\n');
  if (eventLine) lines.push(eventLine);
  let index = lines.findIndex(line => statusLegendAnchor(line));
  if (index < 0) index = lines.findIndex(line => statusValueAnchor(line));
  if (index >= 0) lines.splice(index + 1, 0, eco);
  else lines.push(eco);
  return lines.join('\n');
}

// 状态行锚点：注入块改文案时这两处（本文件与 host/probe.js）要一起改。
export const statusValueAnchor = line => line.startsWith('心情 ') && line.includes('/100');
export const statusLegendAnchor = line => line.startsWith('心情：<40');

export function openProbeGame(config) {
  const store = openState({...config,conversationKey:'probe-game/'+config.conversationKey});
  const read = () => store.read(data => data.rows('round'));
  return {
    prepare(round) {
      store.write(data => {
        data.put('round',round.id,{id:round.id,at:round.at,nextAt:round.nextAt,date:round.life?.date ?? null,
          before:gamePoints(round.life),status:'selecting'});
        for (const row of data.rows('round').filter(row => row.after && !['reserved','resting','accepted','unknown'].includes(row.status)).slice(80))
          data.remove('round',row.id);
      });
    },
    mark(id,patch) {
      store.write(data => {
        const row = data.get('round',id);
        if (!row) return;
        data.put('round',id,{...row,...patch});
      });
    },
    advance(at,lifeAt,jobStatus) {
      const changes = [];
      for (const old of read()) {
        if (old.after && old.status !== 'accepted' && old.status !== 'unknown') continue;
        let patch = {};
        if (old.jobId && ['reserved','accepted','unknown'].includes(old.status)) {
          const job = jobStatus(old.jobId);
          const status = job?.status;
          if (['done','failed','unknown'].includes(status) && status !== old.status) {
            patch = {status,result:status === 'done' ? '作品已保存' : status === 'failed'
              ? [job?.origin === 'auto' ? '生成失败，额度已返还' : '生成失败',safeText(job.error,35)].filter(Boolean).join('，')
              : '生成结果待核对',
              goalImpact:status === 'done' ? '作品 +1' : '无',
              settledAction:status === 'unknown' ? null
                : Array.isArray(old.settledAction) ? old.settledAction : [0,0]};
            if (old.after) patch.late = patch.result;
          } else if (status && old.status === 'reserved') {
            patch = {status:'accepted',result:'已查回任务受理回执',settledAction:null};
          }
        }
        if (!old.after && old.nextAt <= at) {
          const effective = {...old,...patch};
          const status = effective.status === 'selecting' ? 'invalid'
            : ['reserved','resting'].includes(effective.status) ? 'cancelled' : effective.status;
          Object.assign(patch,{after:gamePoints(lifeAt(old.nextAt)),status,boundaryStatus:status,
            ...(['invalid','cancelled','waiting'].includes(status) ? {settledAction:[0,0]} : {})});
        }
        if (Object.keys(patch).length) changes.push([old.id,patch]);
      }
      if (changes.length) store.write(data => {
        for (const [id,patch] of changes) {
          const row = data.get('round',id);
          if (row) data.put('round',id,{...row,...patch});
        }
      });
    },
    history:() => read().filter(row => row.after).slice(0,3),
    // 数值经济的当日用量：只数经济行动（rest/wait/内部动作不占额度），lastAt 决定
    // 下一格经济菜单何时再开（data/actions.json 的 slotMinutes）。
    // 主动搭话用 slotGroup/slotLimit：早/午/晚各 4 条，不再共用一个日上限。
    economy(date, { at = Date.now(), zone = 'Asia/Shanghai' } = {}) {
      const used = {};
      const slotUsed = {};
      const hourUsed = {};
      let lastAt = 0;
      if (!date) return {used, slotUsed, hourUsed, slotLabel:slotOf(at, zone), lastAt};
      const current = slotOf(at, zone);
      const currentHour = hourOf(at, zone);
      const table = actionTable();
      const byId = new Map(table.actions.map(action => [action.id,action]));
      for (const row of read()) {
        if (row.date !== date || typeof row.choice !== 'string' || !isEconomyAction(row.choice)) continue;
        used[row.choice] = (used[row.choice] ?? 0) + 1;
        const action = byId.get(row.choice);
        if (action?.slotGroup && slotOf(row.at, zone) === current)
          slotUsed[action.slotGroup] = (slotUsed[action.slotGroup] ?? 0) + 1;
        if (action?.slotLimits && slotOf(row.at, zone) === current)
          slotUsed[action.id] = (slotUsed[action.id] ?? 0) + 1;
        if (action && hourOf(row.at, zone) === currentHour)
          hourUsed[action.id] = (hourUsed[action.id] ?? 0) + 1;
        if (Number.isFinite(row.at)) lastAt = Math.max(lastAt, row.at);
      }
      return {used, slotUsed, hourUsed, slotLabel:current, lastAt};
    },
    pending:() => read().filter(row => ['accepted','unknown'].includes(row.status)).slice(0,3)
      .map(row => [row.choice,row.goal,historyLabel[row.status],row.jobId].filter(Boolean).join('｜')),
  };
}
