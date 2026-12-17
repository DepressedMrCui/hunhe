import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { signature, stateError } from './state.js';

const dayMs = 86400000;
const taskStates = ['open','done','skipped','cancelled'];
const recurringStates = ['open','done','skipped'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const weekdays = [1,2,3,4,5,6,7];
const iso = milliseconds => new Date(milliseconds).toISOString().slice(0,10);
function fail(message, status = 400) {
  throw Object.assign(new Error(message),{status});
}
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('日期须为 YYYY-MM-DD');
  const time = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(time) || iso(time) !== value) fail('日期无效');
  return time;
}
function title(value, name, limit = 120, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > limit || !allowEmpty && !value.trim()) fail('请检查' + name);
  return value.trim();
}
function identifier(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(value)) fail('ID 须使用字母、数字、下划线或连字符');
  return value;
}
function numeric(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('指标记录必须是有限数值');
  return value;
}
function dates(start,end,maximum = 3660) {
  const first = day(start), last = day(end);
  const count = 1+(last-first)/dayMs;
  if (count < 1 || count > maximum) fail('请检查起止日期与查询跨度');
  return Array.from({length:count},(_,index) => iso(first+index*dayMs));
}
function scheduled(plan,date) {
  return date >= plan.start && date <= plan.end && plan.weekdays.includes(new Date(day(date)).getUTCDay() || 7);
}
function listDefinitions(values, type) {
  if (!Array.isArray(values) || values.length > 24) fail('每日待办或指标最多 24 项');
  const definitions = values.map(row => {
    if (!object(row)) fail('计划项目格式无效');
    const base = { id:identifier(row.id), title:title(row.title,'项目名称') };
    if (type === 'tasks') return {...base,description:title(row.description ?? '','任务说明',2000,true)};
    const metric = {...base,unit:title(row.unit ?? '','单位',32,true)};
    for (const key of ['targetMin','targetMax']) if (row[key] !== undefined && row[key] !== null) metric[key] = numeric(row[key]);
    if (metric.targetMin > metric.targetMax) fail('指标目标下限不能大于上限');
    return metric;
  });
  if (new Set(definitions.map(item => item.id)).size !== definitions.length) fail('项目 ID 不能重复');
  return definitions;
}

function savePlan(state, value) {
  if (!object(value)) fail('缺少计划内容');
  const old = value.id === undefined ? null : state.plans.find(p => p.id === identifier(value.id));
  if (value.id !== undefined && !old) fail('找不到该计划',404);
  const days = value.weekdays ?? old?.weekdays ?? weekdays;
  if (!Array.isArray(days) || !days.length || days.some(n => !weekdays.includes(n))) fail('星期使用 1 至 7');
  const plan = {
    id:old?.id ?? randomUUID(), title:title(value.title ?? old?.title,'计划名称'),
    description:title(value.description ?? old?.description ?? '','计划说明',4000,true),
    start:value.start ?? old?.start, end:value.end ?? old?.end,
    weekdays:[...new Set(days)].sort(), archived:value.archived ?? old?.archived ?? false,
    tasks:listDefinitions(value.tasks ?? old?.tasks ?? [],'tasks'), metrics:listDefinitions(value.metrics ?? old?.metrics ?? [],'metrics'),
  };
  dates(plan.start,plan.end);
  if (typeof plan.archived !== 'boolean' || !plan.tasks.length && !plan.metrics.length)
    fail('计划至少需要一项每日待办或记录指标');
  if (old) {
    const existing = state.records.filter(row => row.planId === plan.id);
    for (const row of existing) {
      if (!scheduled(plan,row.date)) fail('新周期会移出已有记录，请保留这些日期',409);
      for (const key of ['tasks','metrics']) {
        if (Object.keys(row[key]).some(id => !plan[key].some(item => item.id === id))) fail('已有记录的项目须保留',409);
      }
    }
    if (existing.length && old.metrics.some(metric => plan.metrics.find(m => m.id === metric.id)?.unit !== metric.unit))
      fail('已有记录时请保留原单位，新增指标可使用新单位',409);
    state.plans[state.plans.indexOf(old)] = plan;
  } else state.plans.push(plan);
  return plan;
}

function saveTask(state,value) {
  if (!object(value)) fail('缺少待办内容');
  const old = value.id === undefined ? null : state.tasks.find(t => t.id === identifier(value.id));
  if (value.id !== undefined && !old) fail('找不到该待办',404);
  const task = { id:old?.id ?? randomUUID(), title:title(value.title ?? old?.title,'待办名称'),
    description:title(value.description ?? old?.description ?? '','待办说明',4000,true),
    date:value.date ?? old?.date, time:value.time ?? old?.time ?? '', status:value.status ?? old?.status ?? 'open' };
  day(task.date);
  if (task.time !== '' && (typeof task.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(task.time))) fail('时间须为 HH:MM');
  if (!taskStates.includes(task.status)) fail('待办状态无效');
  task.source = old ? old.source ?? 'user' : value.source ?? 'user';
  if (!['user','self','bond','career'].includes(task.source)) fail('未知事件来源');
  task.outcome = title(value.outcome ?? old?.outcome ?? '','实际进展',500,true);
  if (task.source === 'career') {
    task.resultKind = value.resultKind ?? old?.resultKind ?? '';
    if (!['','好的','坏的'].includes(task.resultKind)) fail('职业节点类型无效');
    if (task.resultKind && !task.outcome) fail('请先填写实际进展，再标记职业成果或受挫');
  }
  const origin = old ? old.origin : value.origin;
  if (origin) task.origin = title(origin,'事件出处',80);
  const parentId = old ? old.parentId : value.parentId;
  if (parentId) {
    const parent = state.tasks.find(row => row.id === identifier(parentId));
    if (!parent || parent.date > task.date) fail('前序事件不存在或日期晚于本次安排');
    task.parentId = parent.id;
    task.parentTitle = parent.title;
  }
  if (old && state.tasks.some(t => t.parentId === old.id && t.date < task.date)) fail('请先调整后续安排的日期');
  if (old) state.tasks[state.tasks.indexOf(old)] = task;
  else state.tasks.push(task);
  return task;
}

function getPlan(state, id) {
  const plan = state.plans.find(item => item.id === identifier(id));
  if (!plan) fail('找不到该计划',404);
  return plan;
}
function patchValues(previous, incoming, definitions, convert) {
  const result = {...previous};
  if (incoming === undefined) return result;
  if (!object(incoming)) fail('任务状态或指标需要按项目 ID 提交');
  for (const [id,value] of Object.entries(incoming)) {
    if (!definitions.some(row => row.id === id)) fail('找不到计划项目 ' + id);
    if (value === null) delete result[id];
    else result[id] = convert(value);
  }
  return result;
}
function saveRecord(state,value) {
  if (!object(value)) fail('缺少每日记录');
  const plan = getPlan(state,value.planId);
  day(value.date);
  if (!scheduled(plan,value.date)) fail('该日期不在计划的安排内');
  const old = state.records.find(row => row.planId === plan.id && row.date === value.date);
  const record = { planId:plan.id,date:value.date,
    tasks:patchValues(old?.tasks,value.tasks,plan.tasks, status => {
      if (!recurringStates.includes(status)) fail('每日计划任务状态无效');
      return status;
    }),
    metrics:patchValues(old?.metrics,value.metrics,plan.metrics,numeric),
    note:title(value.note ?? old?.note ?? '','当天备注',4000,true),
  };
  if (old) state.records[state.records.indexOf(old)] = record;
  else state.records.push(record);
  return record;
}

const writers = { plan:savePlan, task:saveTask, record:saveRecord };
function planDay(plan,date,record) {
  const tasks = plan.tasks.map(task => ({...task,status:record && Object.hasOwn(record.tasks,task.id) ? record.tasks[task.id] : 'unrecorded'}));
  const metrics = plan.metrics.map(metric => ({...metric,value:record && Object.hasOwn(record.metrics,metric.id) ? record.metrics[metric.id] : null}));
  return {planId:plan.id,title:plan.title,date,tasks,metrics,note:record?.note ?? ''};
}
const empty = () => ({version:1, revision:0, plans:[], tasks:[], records:[], receipts:[]});
const chronological = (a,b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time);

export function openCalendar({ roleId, conversationKey, calendarDir }, today) {
  const root = calendarDir ?? join(process.env.DSH_HOME ?? join(homedir(),'.dsh'),'companion-gate-test','calendars');
  const key = createHash('sha256').update(JSON.stringify([roleId,conversationKey])).digest('hex');
  const file = join(root,key + '.json');
  const lock = file + '.lock';
  function load() {
    if (!roleId || !/^(private|group):\d+$/.test(conversationKey ?? '')) fail('请先绑定角色和会话',403);
    try {
      const data = JSON.parse(readFileSync(file,'utf8'));
      if (data.version !== 1 || !Number.isSafeInteger(data.revision) ||
          !['plans','tasks','records','receipts'].every(field => Array.isArray(data[field]))) fail('日历文件格式不兼容',500);
      return data;
    } catch (error) { if (error.code === 'ENOENT') return empty(); throw error; }
  }
  return {
    listTasks: () => load().tasks,
    validateTask: value => saveTask(empty(),value),
    committedAfter: revision => load().receipts
      .filter(row => row.audit && row.result.revision > revision)
      .slice(0,100),
    read(input = {}) {
      const state = load();
      const here = today();
      const common = {revision:state.revision,today:here};
      if (input.view === 'plans') return {...common,plans:state.plans};
      if (input.view === 'progress') {
        const plan = getPlan(state,input.planId);
        const through = input.end ?? here;
        day(through);
        const history = new Map(state.records.filter(row => row.planId === plan.id).map(row => [row.date,row]));
        const elapsed = through < plan.start ? [] : dates(plan.start,through < plan.end ? through : plan.end)
          .filter(date => scheduled(plan,date));
        const progress = { scheduledDays:elapsed.length, daysWithRecords:0, allTasksDoneDays:0, recordedMetrics:0 };
        for (const date of elapsed) {
          const row = history.get(date);
          if (!row) continue;
          if (Object.keys(row.tasks).length || Object.keys(row.metrics).length || row.note) progress.daysWithRecords++;
          if (plan.tasks.length && plan.tasks.every(task => row.tasks[task.id] === 'done')) progress.allTasksDoneDays++;
          progress.recordedMetrics += Object.keys(row.metrics).length;
        }
        return {...common,plan,through,progress};
      }
      if (![undefined,'day','range'].includes(input.view)) fail('查询类型无效');
      const start = input.start ?? here;
      const range = dates(start,input.view === 'range' ? (input.end ?? start) : start,366);
      const last = range.at(-1);
      const selected = input.planId ? [getPlan(state,input.planId)] : state.plans;
      const days = new Map(range.map(date => [date,{date,tasks:[],plans:[]}]));
      for (const task of state.tasks.filter(row => row.date >= start && row.date <= last).sort(chronological)) {
        if (!input.planId) days.get(task.date).tasks.push(task);
      }
      const records = new Map(state.records.map(row => [row.planId + '/' + row.date,row]));
      for (const plan of selected) for (const date of range) {
        const record = records.get(plan.id + '/' + date);
        if (scheduled(plan,date) && (!plan.archived || record || input.planId)) {
          days.get(date).plans.push(planDay(plan,date,record));
        }
      }
      return {...common,days:[...days.values()]};
    },
    write(input = {}) {
      if (!object(input)) fail('保存请求无效');
      const {type,value,operationId,ifRevision,audit} = input;
      if (typeof type !== 'string' || !Object.hasOwn(writers,type)) fail('保存类型无效');
      if (operationId !== undefined) identifier(operationId);
      load();
      mkdirSync(root,{recursive:true});
      let fd;
      try { fd = openSync(lock,'wx'); }
      catch (error) { if (error.code === 'EEXIST') fail('日历正在保存，请稍后重试',409); throw error; }
      try {
        const state = load();
        const fingerprint = audit ? signature([type,value,ifRevision ?? null,audit.kind]) : JSON.stringify([type,value]);
        const receipt = operationId && state.receipts.find(row => row.id === operationId);
        if (receipt) {
          if (receipt.signature !== fingerprint) throw stateError('operation_conflict','操作 ID 已被用于其它内容',409);
          return {...receipt.result,repeated:true};
        }
        if (ifRevision !== undefined && ifRevision !== state.revision) fail('日历已更新，请刷新后再保存',409);
        const previous = !audit ? undefined : type === 'record'
          ? state.records.find(row => row.planId === value?.planId && row.date === value?.date)
          : state[type === 'plan' ? 'plans' : 'tasks'].find(row => row.id === value?.id);
        const saved = writers[type](state,value);
        const result = {ok:true,type,saved,operationId:operationId ?? randomUUID(), revision:++state.revision};
        if (audit) {
          result.status = 'saved';
          result.itemId = type === 'record' ? saved.planId + '/' + saved.date : saved.id;
          result.appliedAt = audit.at;
        }
        state.receipts = [...state.receipts.filter(row => row.audit),
          ...state.receipts.filter(row => !row.audit).slice(-199),
          {id:result.operationId,signature:fingerprint,result,...(audit ? {audit:{...audit,previous:previous ?? null}} : {})}];
        const draft = file + '.' + randomUUID() + '.tmp';
        try { writeFileSync(draft,JSON.stringify(state,null,2),{flag:'wx'}); renameSync(draft,file); }
        finally { try { unlinkSync(draft); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
        return result;
      } finally { closeSync(fd); unlinkSync(lock); }
    },
  };
}
