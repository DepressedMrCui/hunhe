import {existsSync,readFileSync,mkdirSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';

import {atomicWriteJson as save,ensureInitializedDataDir} from '../companion-gate/host/ag-paths.js';
import {openMonthlyArchive} from './monthly-memory.mjs';

export const root=resolve(import.meta.dirname,'..');
const base=process.env.SOUL_TEST_DIR && process.env.SOUL_PROFILE==='test'
  ? process.env.SOUL_TEST_DIR
  : (process.env.SOUL_DATA_DIR ? resolve(process.env.SOUL_DATA_DIR) : resolve(root,'SoulCoreData'));
export const profile=process.env.SOUL_PROFILE||'fresh';
if(!['fresh','test'].includes(profile)) throw Error('存档无效');
export const dir=join(base,profile);
export function read(file,fallback) {
  return existsSync(file)?JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')):fallback;
}
function seed() {
  const tmp=dir+'.init-'+process.pid;
  mkdirSync(base,{recursive:true});
  {
    save(join(tmp,'runtime.json'),{roleId:'小鲸鱼',conversationKey:'private:0',stateWrites:true,creation:true});
    save(join(tmp,'whale/state/mind_graph.json'),{nodes:[],edges:[]});
    save(join(tmp,'surfcore/characters/current.json'),{id:'char-local',dir:join(dir,'surfcore/characters/char-local')});
    mkdirSync(join(tmp,'surfcore/characters/char-local'),{recursive:true});
  }
  renameSync(tmp,dir);
}
export async function bootstrap(){
  process.env.DSH_HOME=process.env.COMPANION_DATA_DIR=dir;
  process.env.PLUGIN_ROOT=root;
  if(!existsSync(dir)) seed();
  mkdirSync(join(dir,'stickers'),{recursive:true});
  ensureInitializedDataDir();
  const {buildCompanionRuntime}=await import('../companion-gate/host/ag-runtime.js');
  return buildCompanionRuntime({mode:'daemon',monthlyArchive:openMonthlyArchive(dir)});
}


