import { calendarSchemas } from './calendar-tools.js';
import { operationKey, signature } from '../providers/state.js';

export const updateName = 'companion_update';
export const memoryReadName = 'companion_memory_read';
const helper = {type:'string'};
const version = {type:'integer',minimum:0};
const schema = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false});
const choices = (...values) => ({type:'string',enum:values});
const output = {
  schema:{type:'object',properties:{},additionalProperties:true},
  render(_args,result) { return [{type:'text',text:JSON.stringify(result)}]; },
};
// 同一 (target,op,patch) 连续失败三次后不再重试，避免一个回合里空转十几次。
const repeatedLimit = 3;
const repeatedResult = {ok:false,code:'repeated_invalid',error:'同一参数已失败三次，请换方法或询问主人'};

export const writeHint = '【魂核写入】用 companion_update 保存，并以回执为准。你可自行记有出处的事实或自己的日记。L1 存事实，L2 存日记。新建用 append，不传 ID。修改用 set，先读 ID 与版本。安排约定用 plan，临时更正当前活动用 life。';
export function mountStateTools(ctx,writes,access,onSaved,whale) {
  const {plan,task,record} = calendarSchemas;
  // 授权一律按**集合**判断（2026-12-05 复核）：
  //   grant.targets 是 companion_update 本轮可写的目标集合，grant.read 是
  //   companion_memory_read 的读权限。host/probe.js 的 writeGrant 按动作给出整
  //   套授权（例如 plan.complete → companion_calendar_read + companion_update），
  //   这里只需要判断集合成员，不再假设"一个回合只给一个工具"。
  const updateAllowed = agent => !!access(agent)?.targets.length;
  const canRead = agent => !!access(agent)?.read;
  const rejected = new Map();
  function failed(grant,exec,key) {
    const turn = [exec.agent?.session?.id ?? '',grant.messageId ?? grant.action ?? ''].join('|');
    const seen = rejected.get(key);
    return seen && seen.turn === turn ? seen.count : 0;
  }
  function remember(grant,exec,key,count) {
    const turn = [exec.agent?.session?.id ?? '',grant.messageId ?? grant.action ?? ''].join('|');
    if (count) rejected.set(key,{turn,count});
    else rejected.delete(key);
    if (rejected.size > 256) rejected.delete(rejected.keys().next().value);
  }
  function failure(error) {
    return {ok:false,code:error.stateCode ?? (error.status === 409 ? 'conflict' : 'save_failed'),
      error:error.status ? error.message : '读取或保存失败，请核对数据目录与权限',
      retryable:!error.status || error.status === 409};
  }
  // 探针 plan.complete 的 goal 只预生成“第一项未完成事项”的命令；但核对时
  // 证据可能指向同一计划、同一天的另一项。授权按 planId+date 放宽，tasks 仍由
  // writes 校验真实事项 ID，不能跨计划/跨日期。
  function planScopeAllows(command, scope) {
    if (!scope || command?.target !== 'plan' || command?.op !== 'set') return false;
    const patch = command.patch ?? {};
    if (patch.type !== 'record') return false;
    const value = patch.value ?? patch;
    if (!value || value.planId !== scope.planId || value.date !== scope.date) return false;
    const tasks = value.tasks;
    return !!tasks && typeof tasks === 'object' && !Array.isArray(tasks) && Object.keys(tasks).length > 0;
  }
  ctx.tools.register({
    name:updateName,
    description:'保存记忆、计划、临时生活状态或人物印象。memory 填 layer/text/note/state。plan 填 type：plan/task 的内容放 value，record 的字段直接放 patch（不要用 value 包一层）。life 用 op=set，activity/place/minutes 可放顶层或 patch，minutes 1–240。relation 新建填 QQ 和名字，当前对话对象可自动绑定。写备注用 note，调整好感用 affinityDelta。修改使用读到的 id 与 ifRevision。重试沿用 operationId。'
      + '每日记录示例 {"target":"plan","op":"append","patch":{"type":"record","planId":"<计划ID>","date":"2026-12-04","metrics":{"item_33c20077":93.5},"note":"当天备注"}}，其中 metrics 的键是 days[].plans[].tasks[].id 这类事项 ID（数字值，null 清除）。'
      + '计划示例 {"target":"plan","op":"append","patch":{"type":"plan","value":{"title":"每周还书","start":"2026-12-04","end":"2027-06-03","weekdays":[5],"tasks":[{"id":"item_1","title":"去图书馆"}]}}}。'
      + '待办示例 {"target":"plan","op":"append","patch":{"type":"task","value":{"title":"还书","date":"2026-12-04","time":"15:00"}}}。',
    parameters:schema({target:choices('memory','plan','life','relation'),op:choices('append','set'),id:helper,
      ifRevision:version,operationId:helper,activity:helper,place:helper,
      minutes:{type:'integer',minimum:1,maximum:240},patch:schema({
        layer:choices('L1','L2'),text:helper,note:helper,state:choices('open','in_progress','done','cancelled'),
        type:choices('plan','task','record'),value:{anyOf:[plan,task,record]},
        planId:{type:'string',description:'计划 ID，取自日历 daily 的 plans[].id'},
        date:{type:'string',description:'角色时区内的日期 YYYY-MM-DD'},
        tasks:{type:'object',description:'事项 ID → open/done/skipped，null 清除',additionalProperties:true},
        metrics:{type:'object',description:'事项 ID → 数值，null 清除',additionalProperties:true},
        activity:helper,place:helper,minutes:{type:'integer',minimum:1,maximum:240},
        qq:helper,name:helper,aliases:{type:'array',items:helper},tags:{type:'array',items:helper},
        affinity:{type:'number'},affinityDelta:{type:'number'},relation:helper,tier:helper,archived:{type:'boolean'},
      })},['target','op']),
    output,
    execute(input,exec) {
      const grant = access(exec?.agent);
      if (!grant?.targets.includes(input?.target))
        return {ok:false,code:'forbidden',error:'本轮未授权这项修改'};
      const {operationId:requested,activity,place,minutes,...rest} = input;
      const command = input.target === 'life'
        ? {target:'life',op:'set',patch:{...(input.patch ?? {}),
          ...(activity !== undefined ? {activity} : {}),
          ...(place !== undefined ? {place} : {}),
          ...(minutes !== undefined ? {minutes} : {})}}
        : rest;
      const permitted = grant.command
        ? signature(command) === signature(grant.command) || planScopeAllows(command,grant.planScope)
        : input.op === 'append' && (input.target !== 'memory' || input.patch?.layer === 'L2');
      if (grant.action && !permitted)
        return {ok:false,code:'forbidden',error:'本轮未授权这项修改'};
      exec.signal?.throwIfAborted();
      const operationId = grant.action ? operationKey('probe',grant.action) :
        requested ?? operationKey('tool',exec.agent.session.id,grant.messageId,exec.callId ?? command);
      if (typeof operationId !== 'string' || !/^[a-f0-9]{64}$/u.test(operationId))
        return {ok:false,code:'invalid_operation',error:'重试请使用原来的操作号'};
      const attempt = signature([command.target,command.op,command.patch]);
      const failures = failed(grant,exec,attempt);
      if (failures >= repeatedLimit) {
        if (grant.action) onSaved(exec.agent,grant.action,repeatedResult);
        return {...repeatedResult};
      }
      try {
        const peer = command.target === 'relation' ? grant.relation?.peer : undefined;
        const result = writes.update(command,{kind:grant.action ? 'probe' : 'session',sourceRef:grant.messageId,peer},operationId);
        remember(grant,exec,attempt,0);
        onSaved(exec.agent,grant.action,result);
        if (peer) {
          const {saved,...receipt} = result;
          return receipt;
        }
        return result;
      } catch (error) {
        const rejectedResult = {...failure(error),operationId};
        if (rejectedResult.retryable === false) remember(grant,exec,attempt,failures + 1);
        if (grant.action) onSaved(exec.agent,grant.action,rejectedResult);
        return rejectedResult;
      }
    },
  },{when:({agent}) => updateAllowed(agent)});
  ctx.tools.register({
    name:memoryReadName,
    description:'按 id 或 query 读取记忆。view=life 读取生活修正，view=relation 读取本轮有权访问的人物卡及版本。',
    parameters:schema({id:helper,query:helper,layer:choices('L1','L2'),view:choices('memory','life','relation')}),
    output,
    execute(input,exec) {
      if (!canRead(exec?.agent)) return {ok:false,code:'forbidden',error:'本轮未授权读取'};
      exec.signal?.throwIfAborted();
      try {
        if (input.view === 'relation') {
          const grant = access(exec.agent)?.relation;
          if (!grant) return {ok:false,code:'forbidden',error:'本轮没有可访问的人物卡'};
          return {ok:true,entries:writes.friends.list({id:input.id,query:input.query,peer:grant.peer}).slice(0,12)};
        }
        if (input.view === 'life') return {ok:true,life:writes.life(Date.now())};
        if (whale().external) return {ok:true,entries:input.query ? whale().search(input.query) : [],
          source:'external_read_only'};
        return {ok:true,entries:writes.memory(input)};
      } catch (error) { return failure(error); }
    },
  },{when:({agent}) => canRead(agent)});
}
