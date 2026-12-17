import { createHash } from 'node:crypto';

export const calendarReadName = 'companion_calendar_read';
export const calendarWriteName = 'companion_calendar_write';
export const calendarHint = '【待办与约定】日历保存计划、单次待办及每日事实记录。查询日期、进度和历史请用日历工具。只有用户明确要求记录或更改，或自然提到吃饭、睡觉、出门、约定等会改变当天日程的事实时才写入；写入前先查当天日历，已有就跳过，以成功回执为准。缺失的数据保持缺失，解释与判断由当前会话完成。';
export const calendarTopic = /待办|代办|日历|约定|计划|完成进度|打卡|记录.{0,12}(热量|体重|运动)|(?:热量|体重|运动).{0,12}(记录|近一周|变化)|今天.{0,8}(热量|体重|运动)/u;
const mutationTopic = /记下|记一笔|记录一下|(?:^|[，。；\s]|帮我|请|给我)(?:记录|安排)|添加|新增|设定|建立|建一个|定个|定一个|制定|标.{0,3}(完成|跳过)|完成了(?=$|[，。！\s])|保存|改成|改为|调整|归档|取消|删除|写入|补上|打卡一下|更新|登记|录入/u;
const noWrite = /不(?:用|要|必|能|想)(?:再|帮我)?(?:记|写|改|保存|创建|添加|删)|别(?:记|写|改|保存|添加|删)/u;
export function calendarIntent(text) {
  if (!calendarTopic.test(text)) return '';
  return mutationTopic.test(text) && !noWrite.test(text) ? 'write' : 'read';
}
const string = {type:'string'};
const number = {type:'number'};
const date = {...string,description:'角色时区内的日期 YYYY-MM-DD'};
const schema = (properties, required = []) => ({type:'object',properties,required,additionalProperties:false});
const array = items => ({type:'array',items});
const enumString = (...values) => ({type:'string',enum:values});
const definition = schema({id:string,title:string,description:string},['id','title']);
const metric = schema({id:string,title:string,unit:string,targetMin:number,targetMax:number},['id','title','unit']);
const plan = schema({id:string,title:string,description:string,start:date,end:date,
  weekdays:array({type:'integer'}),archived:{type:'boolean'},tasks:array(definition),metrics:array(metric)});
const task = schema({id:string,title:string,description:string,date,time:string,status:enumString('open','done','skipped','cancelled')});
const record = schema({planId:string,date,note:string,
  tasks:{type:'object',description:'任务 ID → open/done/skipped，null 清除该记录',additionalProperties:true},
  metrics:{type:'object',description:'指标 ID → 数值，null 清除该记录',additionalProperties:true},
},['planId','date']);
export const calendarSchemas = {plan,task,record};
const output = {
  schema:{type:'object',properties:{},additionalProperties:true},
  render(_args,result) { return [{type:'text',text:JSON.stringify(result)}]; },
};

export function mountCalendarTools(ctx, calendar, getState) {
  const active = (agent, write = false) => {
    const state = agent && getState(agent);
    return !!(state?.mode && (!write || state.mode === 'write' && !state.unified));
  };
  function admitted(exec, write, run) {
    if (!active(exec?.agent,write)) return {ok:false,error:'本轮未授权使用该日历操作'};
    exec.signal?.throwIfAborted();
    try { return run(); }
    catch (error) {
      return {ok:false,error:error.status ? error.message : '日历文件暂时无法读取或保存',
        ...(error.status === 409 ? {conflict:true} : {})};
    }
  }
  ctx.tools.register({
    name:calendarReadName,
    description:'读取绑定日历。plans 列出计划与 ID；day 查询当天待办和实际记录；range 取日期区间的每日记录，长区间请逐月查；progress 给截至某日的计划进度计数。未记录的指标为 null。',
    parameters:schema({view:enumString('plans','day','range','progress'),start:date,end:date,planId:string},['view']),
    output,
    execute(args,exec) { return admitted(exec,false,() => ({ok:true,...calendar.read(args)})); },
  },{when:({agent}) => active(agent)});
  ctx.tools.register({
    name:calendarWriteName,
    description:'按用户明确要求保存。type=plan/task/record 时仅传对应字段。新建不传计划或待办 ID，修改使用已查到的 ID。每日记录只更新提交的项目；0 是有效值，null 清除此项。',
    parameters:schema({type:enumString('plan','task','record'),plan,task,record,ifRevision:{type:'integer'}},['type']),
    output,
    execute(args,exec) {
      return admitted(exec,true,() => {
        const state = getState(exec.agent);
        const operationId = exec.callId === undefined ? undefined :
          createHash('sha256').update(JSON.stringify([exec.agent.id,state.turn,exec.callId])).digest('hex');
        if (!args[args.type] || ['plan','task','record'].some(type => type !== args.type && args[type] !== undefined))
          return {ok:false,error:'只提交与 type 对应的内容'};
        return calendar.write({type:args.type,value:args[args.type],operationId,ifRevision:args.ifRevision});
      });
    },
  },{when:({agent}) => active(agent,true)});
}
