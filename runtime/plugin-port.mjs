import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

// MCP 和 Sidecar 是两个独立进程，共用端口配置，避免误连社区便携版。
export const pluginData=process.env.SOUL_DATA_DIR||join(homedir(),'.gemini','hunhe-0.2.23-data');
export function pluginPort(){
  let port=process.env.SOUL_PORT;
  if(!port){
    try{port=JSON.parse(readFileSync(join(pluginData,'sidecar-env.json'),'utf8')).SOUL_PORT}catch{}
  }
  const n=Number(port);
  return Number.isInteger(n)&&n>0&&n<65536?n:17373;
}
