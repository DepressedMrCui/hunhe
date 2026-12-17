import {cpSync,existsSync,readdirSync,renameSync,mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {dir,profile} from './bootstrap.mjs';
const base=join(dirname(dir),'snapshots',profile);
const stamp=()=>new Date().toISOString().replace(/[:.]/g,'-');
export function backups(){
  return existsSync(base)?readdirSync(base,{withFileTypes:true}).filter(x=>x.isDirectory()&&/^\d{4}-[\dT-]+Z$/.test(x.name)).map(x=>x.name).sort().reverse():[];
}
export function backup(){
  const id=stamp(),tmp=join(base,'.copy-'+id);
  mkdirSync(base,{recursive:true});
  cpSync(dir,tmp,{recursive:true,errorOnExist:true,force:false});
  renameSync(tmp,join(base,id));
  return id;
}
// The old tree becomes a separate snapshot. Never merge newer files into a restored save.
export function restore(id){
  if(!backups().includes(id))throw Error('找不到本档快照');
  const source=join(base,id),tmp=dir+'.restore-'+Date.now();
  if(!existsSync(join(source,'runtime.json')))throw Error('快照缺少运行配置');
  cpSync(source,tmp,{recursive:true,force:false,errorOnExist:true});
  const old=join(base,stamp());
  renameSync(dir,old);
  try{renameSync(tmp,dir)}catch(err){renameSync(old,dir);throw err}
}
