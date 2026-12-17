import { randomUUID } from 'node:crypto';
import { memoryView, openMemoryStates, writeGraphMemory, writeWhale } from '../providers/whale-write.js';
import { object, openState, operationKey, signature, stateError, textValue } from '../providers/state.js';
import { moodLabel } from '../features/schedule-mood.js';
import { readMultipliers, scaleDelta } from '../features/multipliers.js';
import { interactionRules, openFriends, qqId } from '../providers/friends.js';

const hour = 3_600_000;
const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
const positiveCap = {energy:34,mood:22};
// 主人主动对话的被动恢复单独一层日预算，不占探针主动行动的 34 点。
const passiveCap = {energy:4,mood:30};
// 单次正反馈上限：与每日精力上限同值，多周期休息（2–3 个周期）一次结算不被 15 截断。
const positiveEventCap = 24;
const negativeCap = {energy:40,mood:30};
const eventSources = {
  'rest.completed':'probe', 'probe.action':'probe', 'owner.chat':'owner', 'video.completed':'video',
  'conversation.preference':'conversation',
  'appointment.confirmed':'calendar', 'appointment.saved':'calendar',
  'relation.interaction':'friends',
};
const feedbackDefaults = {
  'rest.completed':{mood:3,energy:8,halfLifeH:2},
  // 探针经济/社交行动：实际 delta 放在 facts.delta，默认值只用于配置校验。
  'probe.action':{mood:0,energy:0,halfLifeH:3},
  // 主人主动对话的被动评价：实际 delta 由 companion_owner_tone 校验后写入 facts。
  'owner.chat':{mood:0,energy:0,halfLifeH:2},
  'video.completed':{mood:6,halfLifeH:3},
};
// 每日记录的字段直接写在 patch 上；plan/task 的内容才放 value。写错时按这份说明给可照做的报错。
const recordFields = ['planId','date','tasks','metrics','note'];
const planExamples = {
  record: '{"target":"plan","op":"append","patch":{"type":"record","planId":"<计划ID>","date":"2026-12-04",'
    + '"metrics":{"item_33c20077":93.5,"item_b1f7598d":1800},"note":"当天备注"}}',
  plan: '{"target":"plan","op":"append","patch":{"type":"plan","value":{"title":"每周还书","start":"2026-12-04",'
    + '"end":"2027-06-03","weekdays":[5],"tasks":[{"id":"item_1","title":"去图书馆"}],'
    + '"metrics":[{"id":"item_2","title":"热量摄入","unit":"kcal"}]}}}',
  task: '{"target":"plan","op":"append","patch":{"type":"task","value":{"title":"还书","date":"2026-12-04","time":"15:00"}}}',
};
const recordGuide = '每日记录：planId（计划 ID）与 date（YYYY-MM-DD）必填，可选 tasks、metrics、note，'
  + '这些字段直接放在 patch 里，不要用 value 包一层（只包了 value 的旧写法会自动解包，回执带 normalized:true）。'
  + 'metrics 的键是事项 ID，取自 days[].plans[].tasks[].id 与 days[].plans[].metrics[].id（形如 item_33c20077），'
  + '值为数字，null 清除该项；tasks 的键同源，值为 open/done/skipped。先用 companion_calendar_read 的 view=day 抄 ID。'
  + 'record 用 op=append，不传 id。最小可用：' + planExamples.record;
const planGuide = '计划/待办：新建用 op=append 且不传 id（内容放 value，id 由日历生成），'
  + '修改用 op=set 并带上读到的 id 与 ifRevision（内容同样放 value）。计划示例：' + planExamples.plan
  + '；待办示例：' + planExamples.task;
const planInputError = detail => stateError('invalid_input',detail + '。' + planGuide);
const recordInputError = detail => stateError('invalid_input',detail + '。' + recordGuide);

// 兼容旧写法 {type:'record', value:{planId,date,…}}：只包了一层 value 时自动解包。
function normalizePlanPatch(patch) {
  if (!object(patch) || patch.type !== 'record') return {patch,applied:false};
  const own = Object.keys(patch).filter(key => key !== 'type' && key !== 'value');
  if (own.length || !object(patch.value)) return {patch,applied:false};
  return {patch:{type:'record',...patch.value},applied:true};
}

export function openWrites(config, calendar, getModules, report, onEvent = null) {
  const store = openState(config);
  const friends = openFriends(config);
  // 正反馈（休息/作品）走 gain，负反馈（交流语气）走 loss；行写入时结算成整数点。
  const multipliers = () => readMultipliers(config.multipliers);
  const settleRule = rule => {
    if (!rule || typeof rule !== 'object') return rule;
    const current = multipliers(), next = {...rule};
    if (Object.hasOwn(rule,'mood')) next.mood = scaleDelta(rule.mood,current);
    if (Object.hasOwn(rule,'energy')) next.energy = scaleDelta(rule.energy,current);
    return next;
  };
  const writableMemory = () => !getModules().whale.external;
  const feedback = Object.fromEntries(Object.entries(feedbackDefaults).map(([kind,rule]) => {
    const values = {...rule,...config.feedback?.[kind]};
    if (!(values.halfLifeH > 0 && Number.isFinite(values.halfLifeH)) ||
        !['energy','mood'].every(key => values[key] === undefined || Number.isFinite(values[key]) && values[key] >= 0 && values[key] <= 15))
      throw stateError('invalid_config','请检查正反馈规则 ' + kind);
    return [kind,values];
  }));
  const calendars = new Map();
  function localDate(at,zone) {
    if (!calendars.has(zone)) calendars.set(zone,new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short'}));
    return calendars.get(zone).format(at);
  }
  function feedbackAt(at,zone) {
    return store.read(data => {
      const rows = data.rows('feedback').filter(row => row.occurredAt <= at).sort((a,b) =>
        a.occurredAt-b.occurredAt || a.eventId.localeCompare(b.eventId));
      const offsets = {energy:0,mood:0}, activeTotals = new Map(), passiveTotals = new Map();
      let recentRest = 0;
      for (const row of rows) {
        const kind = row.kind ?? data.get('event',row.eventId)?.kind;
        if (row.occurredAt > at-6*hour && kind === 'rest.completed')
          recentRest++;
        const date = row.date ?? localDate(row.occurredAt,zone);
        const passive = kind === 'owner.chat';
        const all = passive ? passiveTotals : activeTotals;
        const used = all.get(date) ?? {positive:{energy:0,mood:0},negative:{energy:0,mood:0}};
        all.set(date,used);
        const decay = 2 ** (-(at-row.occurredAt)/(row.halfLifeH*hour));
        for (const key of ['energy','mood']) {
          const points = row[key] ?? 0;
          const positive = points >= 0;
          const bucket = positive ? used.positive : used.negative;
          const cap = passive ? passiveCap[key] : positive ? positiveCap[key] : negativeCap[key];
          const applied = Math.min(Math.abs(points),cap-bucket[key],positiveEventCap);
          bucket[key] += applied;
          offsets[key] += (positive ? applied : -applied)*decay;
        }
      }
      return {offsets,recentRest,used:activeTotals.get(localDate(at,zone))?.positive ?? {energy:0,mood:0}};
    });
  }
  function update(command, actor, operationId = randomUUID()) {
    if (!object(command) || !object(command.patch) ||
        Object.keys(command).some(key => !['target','op','id','patch','ifRevision'].includes(key)))
      throw stateError('invalid_input','写入须提供目标、操作与对应内容');
    const {target,op,id,patch,ifRevision} = command;
    if (id !== undefined && (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/iu.test(id)) ||
        ifRevision !== undefined && (!Number.isSafeInteger(ifRevision) || ifRevision < 0))
      throw stateError('invalid_input','条目 ID 或版本无效');
    const now = Date.now();
    if (target === 'relation') return friends.update(command,actor,operationId);
    if (target === 'plan') {
      const normalized = normalizePlanPatch(patch);
      const {type,value} = normalized.patch;
      if (!['plan','task','record'].includes(type))
        throw planInputError('type 只能是 plan、task 或 record，收到 ' + JSON.stringify(type ?? null));
      if (type === 'record') {
        const unknown = Object.keys(normalized.patch).filter(key => key !== 'type' && !recordFields.includes(key));
        if (unknown.length)
          throw recordInputError('record 只接受 ' + recordFields.join('/') + '，收到 ' + unknown.join('、'));
        if (typeof normalized.patch.planId !== 'string' || !normalized.patch.planId.trim())
          throw recordInputError('每日记录缺少 planId');
        if (typeof normalized.patch.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(normalized.patch.date))
          throw recordInputError('每日记录缺少 date（YYYY-MM-DD）');
        if (id !== undefined) throw recordInputError('每日记录不传 id，用 planId 与 date 定位');
        if (op !== 'append' && op !== 'set') throw recordInputError('每日记录用 op=append');
        const record = {...normalized.patch};
        delete record.type;
        let result;
        try {
          result = calendar.write({type:'record',value:record,ifRevision,operationId,
            audit:{at:now,kind:actor.kind,sourceRef:actor.sourceRef ?? null,publishAppointment:false}});
        } catch (error) {
          // 计划 ID、事项 ID、日期不在安排内这类 400 也附上字段说明，避免反复猜结构。
          if (error.status === 400 && !error.stateCode) throw recordInputError(error.message);
          throw error;
        }
        return normalized.applied ? {...result,normalized:true} : result;
      }
      if (Object.keys(normalized.patch).some(key => !['type','value'].includes(key)))
        throw planInputError('plan/task 的 patch 只放 type 与 value；record 才把字段直接放 patch');
      if (!object(value)) throw planInputError('plan/task 缺少 value 对象');
      if (Object.hasOwn(value,'id')) throw planInputError('plan/task 不把 id 写进 value，修改请把 id 放外层');
      if (op === 'append' && id !== undefined) throw planInputError('append 新建不传 id');
      if (op !== 'append' && (op !== 'set' || !id || ifRevision === undefined && actor.kind !== 'panel'))
        throw planInputError('修改须 op=set，并带上读到的 id 与 ifRevision');
      const result = calendar.write({type,value:id ? {...value,id} : value,ifRevision,operationId,
        audit:{at:now,kind:actor.kind,sourceRef:actor.sourceRef ?? null,
          publishAppointment:type === 'task' && op === 'append' && actor.kind !== 'event'}});
      if (type === 'task' && op === 'append' && actor.kind !== 'event' && result.saved.status === 'open') {
        try {
          publishAppointment(result);
        } catch (error) { report('appointment.saved',error); }
      }
      return result;
    }
    if (target !== 'memory' && target !== 'life')
      throw stateError('unsupported_target','该目标通过功能事件结算或尚未启用');
    if (target === 'memory' && actor.kind !== 'event' && !writableMemory())
      throw stateError('provider_read_only','当前外部小鲸鱼库仅支持只读，请切到魂核本地库',403);
    return store.write(data => {
      const fingerprint = signature([command,actor.kind]);
      const prior = data.get('operation',operationId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw stateError('operation_conflict','该操作号已用于其他内容',409);
        return {...prior.result,repeated:true};
      }
      let changed;
      if (target === 'memory') {
        const manager = getModules()?.memoryManager;
        const graphCommand = manager && (command.op === 'append' || /^imx/u.test(command.id ?? ''));
        changed = graphCommand ? writeGraphMemory(manager, command, actor, now) : null;
        if (!changed) changed = writeWhale(data, command, actor, now);
      } else {
        if (op !== 'set' || id || Object.keys(patch).some(key => !['activity','place','minutes'].includes(key)) ||
            !Number.isSafeInteger(patch.minutes) || patch.minutes < 1 || patch.minutes > 240)
          throw stateError('invalid_input','生活修正须填写活动与 1 到 240 分钟的有效期');
        const old = data.get('life','current');
        if (old && ifRevision !== old.revision)
          throw stateError('revision_conflict','请先读取当前生活修正的版本',409);
        const saved = {id:'current',activity:textValue(patch.activity,100,'当前活动'),
          place:patch.place === undefined ? '' : textValue(patch.place,100,'当前位置',true),
          at:now,until:now + patch.minutes * 60_000,revision:(old?.revision ?? 0) + 1};
        data.put('life','current',saved);
        changed = {saved,previous:old};
      }
      const result = {ok:true,status:'saved',operationId,itemId:changed.saved.id,
        revision:changed.saved.revision,appliedAt:now,saved:changed.saved};
      data.put('operation',operationId,{fingerprint,result,audit:{actor,target,previous:changed.previous}});
      return result;
    });
  }

  function effect(event,key,run) {
    const id = operationKey(event.eventId,key);
    if (store.read(data => data.get('effect',id))) return;
    const result = run(id);
    store.write(data => data.put('effect',id,{eventId:event.eventId,key,result}));
  }
  function deliver(event) {
    const {kind,facts,eventId,occurredAt,rule} = event;
    if (rule && kind !== 'relation.interaction') effect(event,'affect',id => store.write(data => {
      const row = {eventId,kind,occurredAt,...settleRule(rule)};
      data.put('feedback',id,row);
      return row;
    }));
    if (kind === 'relation.interaction') effect(event,'relation',id => {
      const result = friends.observe(event);
      if (!result.ignored && result.scope === event.scope && (result.mood < 0 || result.energy < 0)) {
        const zone = getModules().life.settings().timeZone;
        const date = new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short'}).format(occurredAt);
        const current = multipliers();
        store.write(data => data.put('feedback',id,{eventId,occurredAt,date,
          mood:scaleDelta(result.mood,current),energy:scaleDelta(result.energy,current),
          halfLifeH:result.halfLifeH,affinityAtEvent:result.affinityAtEvent,multiplier:result.multiplier,
          personId:result.personId}));
      }
      return result;
    });
    let task;
    if (kind === 'appointment.confirmed') {
      effect(event,'calendar',id => update({target:'plan',op:'append',patch:{type:'task',value:facts.task}},
        {kind:'event',sourceRef:eventId},id));
      task = store.read(data => data.get('effect',operationKey(eventId,'calendar')).result.saved);
    } else if (kind === 'appointment.saved') task = facts.task;
    if (event.remember && (task || kind === 'conversation.preference')) {
      const note = task ? '约定 ' + task.date + (task.time ? ' ' + task.time : '') + ' ' + task.title : facts.text;
      effect(event,'memory',id => update({target:'memory',op:'append',patch:{layer:'L1',text:note,
        ...(task ? {note:'日历条目 ' + task.id} : {})}},
      {kind:'event',sourceRef:task ? 'calendar/' + task.id : facts.messageId},id));
    }
    store.write(data => data.remove('pending',eventId));
  }

  function applyEvent(input, options = {}) {
    const {eventId,kind,occurredAt,source,facts} = input;
    const at = typeof occurredAt === 'string' ? Date.parse(occurredAt) : occurredAt;
    if (typeof eventId !== 'string' || !eventId || eventId.length > 160 || !Object.hasOwn(eventSources,kind) ||
        source?.moduleId !== eventSources[kind] || typeof source.operationId !== 'string' || !source.operationId ||
        source.stage !== 'committed' || !Number.isFinite(at) || at > Date.now() || !object(facts))
      throw stateError('invalid_event','事件来源、阶段或时间无效');
    if (kind.startsWith('appointment.') && (!object(facts.task) ||
        Object.keys(facts.task).some(key => !['id','title','description','date','time','status'].includes(key)) ||
        kind === 'appointment.confirmed' && (facts.task.id !== undefined || facts.task.status !== undefined && facts.task.status !== 'open')))
      throw stateError('invalid_event','约定事件需要有效的新增待办');
    if (kind === 'appointment.confirmed') calendar.validateTask(facts.task);
    if (kind === 'conversation.preference') {
      textValue(facts.text,200,'摘记');
      textValue(facts.messageId,160,'原消息 ID');
    }
    if (kind === 'relation.interaction' && (qqId(facts.qq) !== facts.qq || !Object.hasOwn(interactionRules,facts.tone) ||
        typeof facts.name !== 'string' || facts.name.length > 64))
      throw stateError('invalid_event','互动需要已确认的人物和明确的来言类型');
    let rule = feedback[kind];
    if (kind === 'probe.action') {
      // 行动增量是“选择该行动相对不行动的差值”，按半衰期反馈落账；
      // 不写进 state-core 回执之外的旁路，否则下一次快照永远看不到它。
      const delta = facts.delta;
      const halfLifeH = Number.isFinite(facts.halfLifeH) ? facts.halfLifeH : 3;
      if (!object(delta) ||
          !['mood','energy'].every(key => Number.isFinite(delta[key]) && delta[key] >= -15 && delta[key] <= 15) ||
          !(halfLifeH > 0 && halfLifeH <= 24))
        throw stateError('invalid_event','行动增量需要有效的 mood/energy 与半衰期');
      rule = {...rule,mood:delta.mood,energy:delta.energy,halfLifeH};
    }
    if (kind === 'owner.chat') {
      const delta = facts.delta;
      if (!object(delta) || !['mood','energy'].every(key => Number.isFinite(delta[key]) &&
          delta[key] >= (key === 'mood' ? -3 : -2) && delta[key] <= (key === 'mood' ? 3 : 2)))
        throw stateError('invalid_event','被动评价增量需要 mood -3..3 / energy -2..2');
      rule = {...rule,mood:delta.mood,energy:delta.energy};
    }
    if (kind === 'rest.completed' && facts.reward !== undefined) {
      // 奖励可以按休息周期数放大（restReward 第 4 个参数），这里按单次上限 24 校验；
      // 真正的每日 24 点封顶在 feedbackAt() 的 positiveCap 里。
      if (!object(facts.reward) || !['mood','energy'].every(key => Number.isFinite(facts.reward[key]) &&
          facts.reward[key] >= 0 && facts.reward[key] <= Math.min(positiveEventCap,(rule[key] ?? 0) * 3)))
        throw stateError('invalid_event','休息回执超出配置的收益');
      rule = {...rule,mood:facts.reward.mood,energy:facts.reward.energy};
    }
    const event = store.write(data => {
      const fingerprint = signature([kind,kind === 'conversation.preference' ? null : at,source,facts]);
      const prior = data.get('event',eventId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw stateError('event_conflict','相同事件号的内容不一致',409);
        return data.get('pending',eventId);
      }
      const remember = config.autoMemory !== false && !getModules().whale.external;
      const row = {eventId,kind,occurredAt:at,source,facts,fingerprint,
        rule:kind === 'relation.interaction' ? friends.rule(facts.tone) : rule,
        scope:config.conversationKey,ruleVersion:1,remember};
      data.put('event',eventId,row);
      data.put('pending',eventId,row);
      return row;
    });
    if (event) {
      deliver(event);
      // 探针动作 delta 由 host/probe.js 在结算回执之后落账；它不需要再走
      // observed()（会把同一条 delta 记进 state-core 的 applied 映射，造成对账噪音）。
      if (options.notify !== false) notifyApplied(event);
    }
    return {ok:true,eventId,status:'settled',repeated:!event};
  }

  // 把首次落账的反馈增量交给宿主（state-core 按回合结算用）。增量取落账后的
  // feedback 行（已按乘数结算），而不是重算一遍规则；重放/重复事件不再通知。
  function notifyApplied(event) {
    if (!onEvent || !event) return;
    try {
      const row = store.read(data =>
        data.get('feedback',operationKey(event.eventId,'affect')) ??
        data.get('feedback',operationKey(event.eventId,'relation')));
      if (!row) return;
      onEvent({eventId:event.eventId,kind:event.kind,occurredAt:event.occurredAt,
        delta:{mood:Number.isFinite(row.mood) ? row.mood : 0,
          energy:Number.isFinite(row.energy) ? row.energy : 0}});
    } catch (error) { report('event.notify',error); }
  }

  function publishAppointment(result) {
    // 日历元数据留在日历。只有用户约定能触发原有的约定记忆。
    const {id,title,description,date,time,status,source='user'}=result.saved;
    if (source!=='user') return;
    applyEvent({kind:'appointment.saved',eventId:operationKey('appointment.saved',result.operationId),
      occurredAt:result.appliedAt, source:{moduleId:'calendar',operationId:result.operationId,stage:'committed'},
      facts:{task:{id,title,description,date,time,status}}});
  }

  return {
    update, applyEvent, writableMemory, friends,
    retry() {
      for (const event of store.read(data => data.pending())) {
        try { deliver(event); } catch (error) { report('event.retry',error); }
      }
      const revision = store.read(data => data.get('checkpoint','calendar')) ?? 0;
      for (const row of calendar.committedAfter(revision)) {
        if (row.audit.publishAppointment && row.result.saved.status === 'open') publishAppointment(row.result);
        store.write(data => {
          if ((data.get('checkpoint','calendar') ?? 0) < row.result.revision)
            data.put('checkpoint','calendar',row.result.revision);
        });
      }
    },
    memory({id,query = '',layer} = {}) {
      const key = query.trim().toLowerCase();
      const local = store.read(data => {
        const rows = id ? [data.get('memory',id)].filter(Boolean) : data.rows('memory');
        return rows.filter(row => (!layer || row.layer === layer) &&
          (!key || (row.text + '\n' + row.note).toLowerCase().includes(key))).slice(0,12).map(memoryView);
      });
      let graph = [];
      try {
        const manager = getModules()?.memoryManager;
        if (manager?.list) {
          const items = manager.list({query:id || query,limit:500}).items;
          graph = items.filter(row => (!id || row.id === id) && (!layer || row.layer === layer))
            .slice(0,12).map(row => ({...row, sourceRef:row.layer ? row.layer + '/' + row.id : row.id,
              stateLabel:row.state ?? '未知'}));
        }
      } catch { /* 识海不可读时只返回旧本地记忆 */ }
      const merged = [...graph, ...local.filter(row => !graph.some(item => item.id === row.id))];
      return merged.slice(0,12);
    },
    memoryAll() {
      return store.read(data => data.rows('memory').map(memoryView));
    },
    // 本地 L1/L2 记忆的召回记账：和识海节点一样按 id 命中，但写回 SQLite
    // memory 表，不碰识海文件。调用方把本轮实际注入的 hit ids 一次交进来。
    recordMemoryHits(ids = []) {
      const wanted = new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && id) : []);
      if (!wanted.size) return {ok:true, hits:[], at:Date.now()};
      const at = Date.now();
      return store.write(data => {
        const hits = [];
        for (const row of data.rows('memory')) {
          if (!wanted.has(row.id)) continue;
          const previous = Number.isSafeInteger(row.hits) && row.hits >= 0 ? row.hits : 0;
          const saved = {...row, hits:previous + 1, lastHitAt:at, revision:(row.revision ?? 1) + 1};
          data.put('memory', row.id, saved);
          hits.push(row.id);
        }
        return {ok:true, hits, at};
      });
    },
    memoryStats() {
      return store.read(data => {
        const rows = data.rows('memory');
        const l2 = rows.filter(row => row.layer === 'L2')
          .sort((a,b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
        return {L1:rows.filter(row => row.layer === 'L1').length,L2:l2.length,total:rows.length,
          recentL2:l2.slice(0,12).map(memoryView)};
      });
    },
    graph() {
      return store.read(data => data.rows('memory').filter(row => row.layer === 'L1'));
    },
    pending(day) {
      const memories = writableMemory() ? store.read(data => data.rows('memory').filter(row => openMemoryStates.includes(row.state))) : [];
      const today = calendar.read({view:'day',start:day}).days[0];
      const titles = memories.map(row => row.text).concat(today.tasks.filter(task => task.status === 'open').map(task => task.title),
        today.plans.flatMap(plan => plan.tasks.filter(task => ['unrecorded','open'].includes(task.status)).map(task => task.title)));
      return titles.length ? titles.slice(0,2).map(title => [...title].slice(0,29).join('')).join('、') + '（共' + titles.length + '项）' : '';
    },
    gameGoals(life,future = life) {
      const {revision,days} = calendar.read({view:'range',start:life.date,end:future.date});
      const goals = [];
      for (const day of days) {
        for (const task of day.tasks) {
          const time = task.time || '24:00';
          const deadline = day.date+' '+time;
          if (task.status !== 'open' || day.date !== life.date && (!task.time || deadline > future.date+' '+future.time)) continue;
          const timing = task.time && (day.date === life.date && time <= life.time ? '已到时' :
            deadline <= future.date+' '+future.time ? '本轮内到期' : '');
          goals.push({key:'task/'+task.id,title:task.title,description:task.description,deadline,timing,progress:'0/1',
            writable:day.date === life.date,
            command:{target:'plan',op:'set',id:task.id,ifRevision:revision,patch:{type:'task',value:{status:'done'}}}});
        }
        if (day.date !== life.date) continue;
        for (const plan of day.plans) {
          const open = plan.tasks.find(task => ['open','unrecorded'].includes(task.status));
          if (!open) continue;
          goals.push({key:['record',plan.planId,day.date,open.id].join('/'),title:plan.title+' · '+open.title,
            deadline:day.date+' 24:00',progress:plan.tasks.filter(task => task.status === 'done').length+'/'+plan.tasks.length,
            writable:true,command:{target:'plan',op:'set',ifRevision:revision,
              patch:{type:'record',value:{planId:plan.planId,date:day.date,tasks:{[open.id]:'done'}}}}});
        }
      }
      return goals.sort((a,b) => a.deadline.localeCompare(b.deadline));
    },
    due({date,minute}) {
      const tomorrow = new Date(Date.parse(date + 'T00:00:00Z') + 86_400_000).toISOString().slice(0,10);
      const days = calendar.read({view:'range',start:date,end:minute >= 1425 ? tomorrow : date}).days;
      return days.flatMap((day,offset) => day.tasks.filter(task => {
        if (task.status !== 'open' || !task.time) return false;
        const [hours,minutes] = task.time.split(':').map(Number);
        const left = offset * 1440 + hours * 60 + minutes - minute;
        return left >= 0 && left <= 15;
      }).map(task => ({id:'calendar/due/' + task.id + '/' + task.date + '/' + task.time,
        text:'日历约定 ' + task.date + ' ' + task.time + ' ' + task.title})));
    },
    life(at) {
      const saved = store.read(data => data.get('life','current'));
      return saved && {...saved,active:saved.at <= at && at < saved.until};
    },
    // periods = 本次休息实际占用的周期数（host/probe.js 按 choice.periods 传入）。
    // 基础收益 × 周期数（最多 3 档），再按最近 6 小时休息次数衰减；每日 24 点精力上限
    // 仍由 feedbackAt() 的 positiveCap 统一封顶，所以放大多周期不会突破日上限。
    restReward(base,at,limits,periods = 1) {
      const {recentRest,used} = feedbackAt(at,base.zone ?? getModules().life.settings().timeZone);
      const rate = [1,0.625,0.375][recentRest] ?? 0.25;
      const span = Math.max(1,Math.min(3,Number.isSafeInteger(periods) ? periods : 1));
      const maximum = feedback['rest.completed'];
      const current = multipliers(), gainFactor = current.gain;
      // 奖励上限按“乘数后的整数点”倒推，避免 gain=2 时预估翻倍但实扣被 positiveCap 截断。
      const available = key => gainFactor > 0 ? (positiveCap[key]-used[key]) / gainFactor : 0;
      const points = {energy:base.energy,mood:base.mood.valence*50+50};
      const reward = {}, delta = {};
      for (const key of ['mood','energy']) {
        const ceiling = Math.max(0,limits[key][1]-points[key]);
        const maximumGain = Math.max(0,Math.floor(Math.min((maximum[key] ?? 0)*span*rate,available(key))+1e-8));
        const pressure = base.pressure?.[key] ?? 0;
        const raw = base.feedbackRaw?.[key] ?? points[key]+pressure;
        const projected = gain => clamp(clamp(raw+scaleDelta(gain,current),5,95)-pressure,0,100);
        let gain = maximumGain;
        while (gain > 0 && projected(gain)-points[key] > ceiling+1e-8) gain--;
        delta[key] = Math.max(0,Math.round(projected(gain))-Math.round(points[key]));
        // 预估增量按“当前点 + delta ≤ 健康上限”再夹一次：points 带小数时，四舍五入
        // 可能让 delta 比真实余量多 1 点（多周期休息放大后更容易碰到），这里向下取整。
        delta[key] = Math.min(delta[key],Math.max(0,Math.floor(ceiling+1e-8)));
        reward[key] = delta[key] > 0 ? gain : 0;
      }
      return {reward,delta};
    },
    affect(base,at) {
      const {offsets} = feedbackAt(at,base.zone ?? getModules().life.settings().timeZone);
      const feedbackRaw = {energy:base.energy+offsets.energy,mood:base.mood.valence*50+50+offsets.mood};
      const valence = (clamp(feedbackRaw.mood,5,95)-50)/50;
      return {...base,energy:clamp(feedbackRaw.energy,5,95),
        mood:{...base.mood,valence,label:moodLabel(valence)},offsets,feedbackRaw};
    },
  };
}

export function preferenceEvent(input, happenedAt) {
  const match = /^(?:其实)?我(喜欢|偏爱|不喜欢)([^\r\n。！？?；]{1,32})[。！!]?$/u.exec(input.text.trim());
  if (!match || !input.id || /[、，,：:\d@]|密码|密钥|住址|手机号|身份证/u.test(match[2])) return null;
  const id = operationKey('conversation.preference',input.id);
  return {eventId:id,kind:'conversation.preference',occurredAt:happenedAt,
    source:{moduleId:'conversation',operationId:id,stage:'committed'},
    facts:{messageId:input.id,text:'对方在聊天中说自己' + match[1] + match[2]}};
}
