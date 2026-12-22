import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {loadTonePack,moodTier,energyTier,replyDirective,toneGridForStage} from '../companion-gate/features/state-tone.js';
import {atomicWriteJson} from '../companion-gate/host/ag-paths.js';

const columns={'讨厌':'dislike','正常':'normal','熟人':'familiar'};
const base={
  dislike:'把性格中自我保护的一面表现出来。简短回答正事，遇到越界直接拒绝，不讥讽人。',
  normal:'用最能认出你性格的措辞接话，留一点距离。有人夸奖时用你自己的方式接住。',
  familiar:'放松一点，用你特有的玩笑或关心接话。可以接本群的梗，保留朋友之间的分寸。'
};

export function checkSocial(value){
  const keys=Object.values(columns);
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length)
    throw Error('社交性格需同时填写讨厌、正常、熟人三栏');
  for(const [label,key] of Object.entries(columns)){
    if(typeof value[key]!=='string'||!value[key].trim()||value[key].length>360)
      throw Error('社交性格「'+label+'」请填写 1–360 字');
  }
  if(new Set(keys.map(k=>value[k].trim())).size!==3)throw Error('请区分三栏社交性格的表达');
  return value;
}

// 旧性格卡沿用自己的核心驱动。社交分栏和主人五阶段分别保存。
export function socialTone({stateDir,bond,snapshot}){
  const current=()=>loadTonePack(bond.archetype(),{stateDir});
  function card(pack=current()){
    const social=pack.social??base;
    const stamp=createHash('sha256').update(JSON.stringify([pack.id,social])).digest('hex');
    return {id:pack.id,name:pack.name,drive:pack.coreDrive,social,stamp};
  }
  function update(input){
    const pack=current();
    if(!pack||pack.id!==bond.archetype()||input.stamp!==card(pack).stamp||!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(pack.id))
      throw Error('性格包已变化，请重新打开人格卡');
    atomicWriteJson(join(stateDir,'tone-packs',pack.id+'.json'),{...pack,social:checkSocial(input.social)});
  }
  function ownerTone(s=snapshot()){
    return replyDirective(s.mood,s.energy,bond.stage(),bond.archetype(),{stateDir});
  }
  function forPeer(isOwner,attitude){
    const s=snapshot();
    if(isOwner)return {audience:'主人',tone:ownerTone(s)};
    const pack=current(),key=columns[attitude];
    return {audience:'群友',level:2,attitude,tone:{
      personality:pack.name,coreDrive:pack.coreDrive,
      mood:moodTier(s.mood)?.label,energy:energyTier(s.energy)?.label,
      expression:pack.social?.[key]||base[key]
    }};
  }
  function stickers(s=snapshot()){
    const grid=toneGridForStage(bond.stage(),bond.archetype(),{stateDir});
    const cell=grid.cells[moodTier(s.mood)?.key+':'+energyTier(s.energy)?.key];
    return (cell?.stickers??[]).filter(name=>grid.allowedStickers.includes(name)&&!grid.forbiddenStickers.includes(name));
  }
  return {card,update,ownerTone,forPeer,stickers};
}
