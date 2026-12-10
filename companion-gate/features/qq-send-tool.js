// 魂核原生「把本机文件/图片发到当前 QQ 会话」工具。
// 与 companion_create 的 send 分开：这个不依赖创作任务，任何本机文件都能发；
// 创作任务的 send 在本机 QQ 文件服务不可用时会自动回退到这里。
export const qqSendFileName = 'qq_send_file';
const string = {type:'string'};

export function mountQqSendTool(ctx, qqSend, testSessionId, actionSessionId = '') {
  if (!qqSend || typeof qqSend.sendFile !== 'function') return;
  ctx.tools.register({
    name:qqSendFileName,
    description:'把本机文件/图片发到当前绑定的 QQ 会话（私聊或群）。path 传本机绝对路径，url 传 http(s) 地址；kind=image 按图片内联发送，kind=file 走 QQ 文件上传。caption 会先作为一条文字发出去。创作作品优先用 companion_create 的 send，它会自动选对文件；这个工具用于其它本地文件。',
    parameters:{type:'object',properties:{
      path:string, url:string, name:string, caption:string,
      kind:{type:'string',enum:['image','file'],description:'省略时按扩展名判断'},
    },additionalProperties:false},
    output:{schema:{type:'object',additionalProperties:true},
      render(_args,result) { return [{type:'text',text:JSON.stringify(result)}]; }},
    async execute(input,exec) {
      exec.signal?.throwIfAborted();
      try {
        const result = await qqSend.sendFile({
          path:input.path, url:input.url, name:input.name, caption:input.caption, kind:input.kind,
        });
        return {ok:true,...result};
      } catch (error) {
        return {ok:false,code:error.stateCode ?? 'send_failed',error:error.message};
      }
    },
  },{when:({agent}) => agent?.session?.id === testSessionId ||
    !!actionSessionId && agent?.session?.id === actionSessionId});
}
