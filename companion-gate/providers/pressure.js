import { object, openState, signature, stateError } from './state.js';
import { moodLabel } from '../features/schedule-mood.js';
import { readMultipliers, scaleDelta } from '../features/multipliers.js';
import { cdState, daytypeLoss, interactionCd, probeEconomy } from '../core/economy.js';

const minute = 60_000;
const maxProbeGap = 90_000;
const kinds = ['meeting','commute','work','owner','group'];
export const pressureNames = {
  meeting:'拍摄/活动',commute:'赶路',work:'工作/直播',owner:'主人未交流',group:'当前群未交流',
};
const rule = (keywords,delay,every,mood,energy,moodCap,energyCap) =>
  ({enabled:false,keywords,delay,every,mood,energy,moodCap,energyCap});
const defaults = {
  revision:0,
  rules:{meeting:rule('拍摄、棚拍、场照、商演、直播、活动、逛展、外景',15,15,1,3,6,14),
    commute:rule('赶路、路上、通勤、坐车',20,20,0,2,3,8),
    work:rule('工作、加班、赶工、拍摄、棚拍、场照、商演、直播',30,30,1,2,7,12),
    owner:rule('',360,60,1,0,8,0),group:rule('',180,60,0.5,0,4,0)},
  limits:{mood:[40,80],energy:[60,85],moodCap:20,energyCap:24,recovery:120},
  bridge:{address:'',key:''},
};
const bounds = (n,low,high) => Number.isFinite(n) && n >= low && n <= high;
const noLoss = () => Object.fromEntries(kinds.map(key => [key,{mood:0,energy:0,nextAt:null}]));
const clamp = n => Math.max(0,Math.min(100,n));

function integer(n,low,high) { return Number.isSafeInteger(n) && bounds(n,low,high); }
function normalizeRules(input) {
  if (!object(input?.rules) || !object(input.limits)) throw stateError('invalid_pressure','调测规则不完整');
  const rules = {};
  for (const name of kinds) {
    const row = input.rules[name];
    if (!object(row) || typeof row.enabled !== 'boolean' || typeof row.keywords !== 'string' || row.keywords.length > 200 ||
        !integer(row.delay,0,2880) || !integer(row.every,1,1440) || !bounds(row.mood,0,20) ||
        !bounds(row.energy,0,20) || !bounds(row.moodCap,0,60) || !bounds(row.energyCap,0,60))
      throw stateError('invalid_pressure','请检查 '+pressureNames[name]+' 的每次扣分、周期与封顶');
    const words = row.keywords.split(/[,，、\n]/u).map(word => word.trim()).filter(Boolean);
    if (row.enabled && kinds.indexOf(name) < 3 && !words.length)
      throw stateError('invalid_pressure',pressureNames[name]+' 需要活动关键词');
    rules[name] = {enabled:row.enabled,keywords:words.join('、'),delay:row.delay,every:row.every,
      mood:row.mood,energy:row.energy,moodCap:row.moodCap,energyCap:row.energyCap};
  }
  const l = input.limits;
  if (!['mood','energy'].every(key => Array.isArray(l[key]) && l[key].length === 2 &&
        l[key].every(n => integer(n,0,100)) && l[key][0] <= l[key][1]) ||
      !bounds(l.moodCap,0,80) || !bounds(l.energyCap,0,80) || !integer(l.recovery,15,480))
    throw stateError('invalid_pressure','请检查压力参数、扣分总上限与恢复时间');
  return {rules,limits:{mood:l.mood,energy:l.energy,moodCap:l.moodCap,energyCap:l.energyCap,recovery:l.recovery}};
}

function bridgeSettings(input,old) {
  if (!object(input) || typeof input.address !== 'string' || input.address.length > 220 ||
      input.key !== undefined && (typeof input.key !== 'string' || input.key.length > 512 || /[\r\n]/u.test(input.key)))
    throw stateError('invalid_pressure','请检查 SurfCore 连接设置');
  if (!input.address.trim()) return {address:'',key:''};
  let url;
  try { url = new URL(input.address.trim()); } catch { throw stateError('invalid_pressure','SurfCore 需要本机 HTTP 地址'); }
  if (!['http:','https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || !['/','/api/status'].includes(url.pathname))
    throw stateError('invalid_pressure','请填写本机 SurfCore 控制台地址');
  return {address:url.origin,key:input.clearKey ? '' : input.key?.trim() || (url.origin === old.address ? old.key : '')};
}
const publicSettings = settings => {
  const {key,...bridge}=settings.bridge;
  return {...settings,bridge:{...bridge,hasKey:!!key}};
};

function scheduleKind(activity,rules) {
  return kinds.slice(0,3).find(key => rules[key].keywords.split('、')
    .some(word => word && activity.includes(word)));
}
function contributions(versions,at,windows,contacts) {
  const byRule = noLoss();
  const current = versions.at(-1).settings;
  for (const [index,version] of versions.entries()) {
    const stop = versions[index+1]?.since ?? Infinity;
    if (version.since > at) continue;
    const {rules,limits} = version.settings;
    const work = windows.flatMap(w => {
      const key = scheduleKind(w.activity,rules);
      return key ? [{...w,key}] : [];
    });
    for (const {key,start,end} of work.concat(contacts)) {
      const row = rules[key];
      if (!row.enabled) continue;
      const begin = Math.max(start,version.since);
      const ends = Math.min(end,stop);
      const until = Math.min(at,ends,stop-1);
      const first = begin+row.delay*minute;
      const count = until < first ? 0 : 1+Math.floor((until-first)/(row.every*minute));
      const next = first+count*row.every*minute;
      const previous = byRule[key];
      if (begin <= at && next > at && next <= ends && next < stop && (!previous.nextAt || next < previous.nextAt) &&
          (row.mood > 0 && count*row.mood < row.moodCap || row.energy > 0 && count*row.energy < row.energyCap)) previous.nextAt = next;
      if (!count) continue;
      const residual = 2 ** (-Math.max(0,at-ends)/(limits.recovery*minute));
      previous.mood += Math.min(count*row.mood,row.moodCap)*residual;
      previous.energy += Math.min(count*row.energy,row.energyCap)*residual;
    }
  }
  const lines = kinds.map(key => {
    const row = byRule[key];
    return {key,label:pressureNames[key],mood:Math.min(row.mood,current.rules[key].moodCap),
      energy:Math.min(row.energy,current.rules[key].energyCap),nextAt:row.nextAt};
  });
  const sum = key => Math.min(current.limits[key+'Cap'],lines.reduce((value,row) => value+row[key],0));
  return {mood:sum('mood'),energy:sum('energy'),lines};
}

export function openPressure(config,{now=Date.now} = {}) {
  const store = openState({...config,conversationKey:'pressure/'+config.conversationKey});
  const seed = normalizeRules({...defaults,limits:{...defaults.limits,...config.gameHealth}});
  const first = {since:0,settings:{...defaults,...seed}};
  const versions = data => {
    const rows = data.rows('settings');
    return [first,...rows.reverse()];
  };
  const timeline = () => store.read(versions);
  const read = () => timeline().at(-1).settings;
  let online = null, observed = [];
  const close = () => {
    if (!online) return;
    observed.push({start:online.start,end:online.confirmed});
    observed = observed.slice(-50);
    online = null;
  };
  function syncHealth(at) {
    if (online && at-online.confirmed > maxProbeGap) close();
  }
  function knownContacts(asOf) {
    const at = now();
    syncHealth(at);
    const windows = online ? observed.concat({start:online.start,end:Infinity}) : observed;
    const history = store.read(data => data.rows('contact')).filter(row => row.at <= Math.min(at,asOf));
    return kinds.slice(3).flatMap(key => windows.flatMap(w => {
      const relevant = history.filter(row => row.key === key && row.at <= w.end).sort((a,b) => a.at-b.at);
      if (!relevant.length) return [];
      const before = relevant.findLast(row => row.at <= w.start);
      const anchors = [...(before ? [w.start] : []),...relevant.filter(row => row.at > w.start).map(row => row.at)];
      return anchors.map((start,i) => ({key,start,end:anchors[i+1] ?? w.end}));
    }));
  }
  function pressure(at,life,series,contacts) {
    const live = series.filter(row => row.since <= at);
    if (!live.some(row => kinds.some(key => row.settings.rules[key].enabled))) return null;
    const from = at-80*60*minute;
    return contributions(live,at,life.pressureWindows(from,at),contacts ?? knownContacts(at));
  }
  // 交流 CD 的最近互动：owner / group 各取 at 之前最新一条 contact。
  // 只认已有记录；从没记录过的一路按「未知」处理，不凭空扣分。
  function lastContacts(at) {
    return store.read(data => {
      const out = {owner:null,group:null};
      for (const row of data.rows('contact')) {
        if (!(row.key in out) || !Number.isFinite(row.at) || row.at > at) continue;
        if (out[row.key] === null || row.at > out[row.key]) out[row.key] = row.at;
      }
      return out;
    });
  }
  // 固有项：日型每小时衰减（从 00:00 起累积）+ 交流 CD（窗口/每小时/不叠加）。
  // 返回的是「压力口径」：正数=扣分，负数=恢复（休息日的精力 +0.4/小时就是负数）。
  // 两项都不写 feedback、不占每日正反馈额度，只在 modify() 里跟周期扣分一起结算。
  // 被动恢复/衰减的基准：以 50 为中线。低于 50 恢复更明显；高于 50 恢复更弱。
  // 扣减同理：低值扣得少，高值扣得多。范围限制在 0.4–1.6，避免极端数值跳变。
  const passiveRecoveryFactor = value => clamp(1 + (50 - value) / 50, 0.4, 1.6);
  const passiveDecayFactor = value => clamp(1 + (value - 50) / 50, 0.4, 1.6);
  const EVENING_START = 18 * 60;
  const EVENING_RECOVERY_PER_HOUR = 4;
  const PASSIVE_FLOOR = 20;
  const PASSIVE_CEILING = 80;
  function inherent(state,at,life,limits) {
    const probe = probeEconomy(config.economy);
    if (!probe.enabled) return null;
    // 18:00 后不再走日型衰减/交流 CD 的被动扣分，统一由晚间恢复接管。
    if (Number(state.minute) >= EVENING_START) return null;
    const zone = life?.settings?.().timeZone ?? config.timeZone ?? 'Asia/Shanghai';
    const decay = daytypeLoss(state.day?.dayType?.name, state.minute, probe.daytypeDecay);
    const total = {mood:0,energy:0};
    const lines = [];
    if (decay.type && (decay.mood || decay.energy)) {
      total.mood += -decay.mood;
      total.energy += -decay.energy;
      lines.push({key:'daytype',label:'日型·' + decay.type.label.replace(/（.*$/u,''),
        mood:-decay.mood,energy:-decay.energy,nextAt:null});
    }
    if (probe.interactionCd.enabled) {
      const rule = interactionCd(config.economy);
      const contacts = lastContacts(at);
      for (const key of ['owner','group']) {
        // 没有任何互动记录时按「未知」处理，不凭空扣分（与周期规则一致）。
        const row = cdState({last:contacts[key],at,zone,rule,recovery:limits.recovery,
          enabled:probe.interactionCd.enabled});
        if (!row.active || !(row.loss < 0)) continue;
        total.mood += -row.loss;
        lines.push({key:'cd.' + key,label:pressureNames[key] + '超时',mood:-row.loss,energy:0,nextAt:null});
      }
    }
    return total.mood || total.energy || lines.length ? {mood:total.mood,energy:total.energy,lines} : null;
  }
  return {
    settings() {
      syncHealth(now());
      const contacts = store.read(data => {
        const rows = data.rows('contact');
        return Object.fromEntries(['owner','group'].map(key => [key,Math.max(0,...rows.filter(row => row.key === key).map(row => row.at)) || null]));
      });
      return {...publicSettings(read()),observation:online ? 'online' : 'unknown',contacts};
    },
    health:() => read().limits,
    configure(input) {
      const at = now();
      const updated = store.write(data => {
        const all = versions(data), last = all.at(-1);
        const old = last.settings;
        if (input?.revision !== old.revision) throw stateError('revision_conflict','设置已变化，请刷新后重试',409);
        const next = {...normalizeRules(input),revision:old.revision+1,bridge:bridgeSettings(input.bridge,old.bridge)};
        if (signature(next.bridge) !== signature(old.bridge)) close();
        const since = signature([next.rules,next.limits]) === signature([old.rules,old.limits]) ? last.since : at;
        if (old.revision) {
          if (since === last.since) data.remove('settings',String(old.revision));
          else data.put('settings',String(old.revision),{...last,settings:{...old,bridge:{address:'',key:''}}});
        }
        data.put('settings',String(next.revision),{since,settings:next});
        for (const expired of all.filter((row,i) => i>0 && all[i+1]?.since < at-80*60*minute))
          data.remove('settings',String(expired.settings.revision));
        return next;
      });
      return publicSettings(updated);
    },
    observe(rows) {
      const at = now();
      const entries = rows.filter(row => row.id && row.peer && Number.isFinite(row.at) && row.at <= at &&
          (row.owner || row.direct && config.conversationKey.startsWith('group:')))
        .map(row => ({id:row.id,key:row.owner ? 'owner' : 'group',at:row.at}));
      if (!entries.length) return;
      store.write(data => {
        for (const row of entries) data.put('contact',row.key+':'+row.id,row);
        const stream = data.rows('contact');
        for (const key of ['owner','group']) {
          const rows = stream.filter(row => row.key === key).sort((a,b) => b.at-a.at);
          // Keep the most recent contact before the projection window as an anchor.
          for (const row of rows.filter(row => row.at < at-80*60*minute).slice(1))
            data.remove('contact',key+':'+row.id);
        }
      });
    },
    // 经济行动（发自拍/唠嗑/唱歌）算一次「互动」，重置对应一路的交流 CD。
    // 与 observe() 共用 contact 流，但只写一条时间戳，不参与周期扣分窗口。
    contact(key, at) {
      if (!['owner','group'].includes(key) || !Number.isFinite(at)) return;
      const row = {id:'eco-' + at,key,at,economy:true};
      store.write(data => {
        data.put('contact',row.key + ':' + row.id,row);
        const rows = data.rows('contact').filter(item => item.key === key).sort((a,b) => b.at-a.at);
        for (const old of rows.slice(200)) data.remove('contact',key + ':' + old.id);
      });
    },
    observeLocal(connected) {
      const at=now();
      syncHealth(at);
      if(connected) online={start:online?.start ?? at,confirmed:at};
      else close();
    },
    modify(state,at,life) {
      if(state.pressure!==undefined)return state;
      const result=compute(state,at,life);
      // 在新日的前三小时逐步释放日界线偏差。只对齐两个固定时点，
      // 零点以后的活动、互动和事件仍按原增量生效。不会递归跨天。
      if(state.minute>=180 || !Number.isFinite(state.minute)||!life?.at)return result;
      const midnight=at-state.minute*minute;
      const prior=compute(life.at(new Date(midnight-minute)),midnight-minute,life);
      const initial=compute(life.at(new Date(midnight)),midnight,life);
      const t=state.minute/180, factor=1-t*t*(3-2*t);
      const mood=clamp((result.mood.valence+1)*50+(prior.mood.valence-initial.mood.valence)*50*factor);
      const energy=clamp(result.energy+(prior.energy-initial.energy)*factor);
      const valence=mood/50-1;
      const line={key:'overnight',label:'跨日延续',mood:(result.mood.valence-valence)*50,energy:result.energy-energy,nextAt:null};
      return {...result,energy,mood:{...result.mood,valence,label:moodLabel(valence)},
        pressure:{...result.pressure,mood:(valence-state.mood.valence)*50,energy:energy-state.energy,lines:[...(result.pressure?.lines??[]),line]}};
    },
    preview
  };
  function compute(state,at,life) {
      // 已经带 pressure 的状态是装配后的结果（features/integrated.js / state-core），
      // 再算一次会把日型衰减与 CD 重复扣一遍；这里保持幂等。
      if (state?.pressure !== undefined) return state;
      const evening = Number(state.minute) >= EVENING_START;
      const beforeMood = clamp((state.mood.valence + 1) * 50);
      const beforeEnergy = clamp(state.energy);
      // 18:00 后停止被动衰减，改为累计晚间恢复；恢复量按当前值相对 50 缩放。
      const hours = evening ? Math.max(0, (Number(state.minute) - EVENING_START) / 60) : 0;
      const recoveryMood = evening && beforeMood < PASSIVE_CEILING
        ? Math.min(PASSIVE_CEILING - beforeMood,
          EVENING_RECOVERY_PER_HOUR * hours * passiveRecoveryFactor(beforeMood))
        : 0;
      const recoveryEnergy = evening && beforeEnergy < PASSIVE_CEILING
        ? Math.min(PASSIVE_CEILING - beforeEnergy,
          EVENING_RECOVERY_PER_HOUR * hours * passiveRecoveryFactor(beforeEnergy))
        : 0;
      // 18:00 后不能直接从原始 base 重新起算：那会把白天累计的压力一次性抹掉，
      // 表现为 18:00 心情从 20 附近硬跳到 67。先从 17:59 算出“晚间前底值”，
      // 再只叠加当天的晚间恢复。
      if (evening) {
        const preAt = at - (state.minute-EVENING_START+1)*minute;
        const preState = {...state, minute:EVENING_START - 1};
        const limits = read().limits;
        const preImpact = pressure(preAt,life,timeline());
        const preExtra = inherent(preState,preAt,life,limits);
        const current = readMultipliers(config.multipliers);
        const totalMood = (preImpact?.mood ?? 0) + (preExtra?.mood ?? 0);
        const totalEnergy = (preImpact?.energy ?? 0) + (preExtra?.energy ?? 0);
        const preMoodLoss = -scaleDelta(-totalMood,current) * passiveDecayFactor(beforeMood);
        const preEnergyLoss = -scaleDelta(-totalEnergy,current) * passiveDecayFactor(beforeEnergy);
        let preMood = clamp(beforeMood - preMoodLoss);
        let preEnergy = clamp(beforeEnergy - preEnergyLoss);
        if (beforeMood >= PASSIVE_FLOOR) preMood = Math.max(PASSIVE_FLOOR, preMood);
        if (beforeEnergy >= PASSIVE_FLOOR) preEnergy = Math.max(PASSIVE_FLOOR, preEnergy);
        // 80 只限制新恢复量，原有的高值不因进入晚间而被扣掉。
        // 与白天末端的 writes.affect 保持一致，避免换序后出现额外增益。
        const recover=(before,gain)=>Math.min(95,Math.max(PASSIVE_CEILING,before),before+gain);
        const points = recover(preMood,recoveryMood);
        const energy = recover(preEnergy,recoveryEnergy);
        const preLines = [...(preImpact?.lines ?? []),...(preExtra?.lines ?? [])];
        if (recoveryMood || recoveryEnergy) {
          preLines.push({key:'evening.recovery',label:'晚间被动恢复',
            mood:-recoveryMood,energy:-recoveryEnergy,nextAt:null});
        }
        const valence = points/50-1;
        return {...state,energy,
          mood:{...state.mood,valence,label:moodLabel(valence)},
          pressure:{...(preImpact ?? {}),mood:points-beforeMood,energy:energy-beforeEnergy,
            lines:preLines}};
      }
      const limits = read().limits;
      const extra = inherent(state, at, life, limits);
      const impact = pressure(at,life,timeline());
      if (!impact && !extra && !recoveryMood && !recoveryEnergy) return state;
      const lines = [...(impact?.lines ?? []),...(extra?.lines ?? [])];
      if (recoveryMood || recoveryEnergy) {
        lines.push({key:'evening.recovery',label:'晚间被动恢复',
          mood:-recoveryMood,energy:-recoveryEnergy,nextAt:null});
      }
      // 周期扣分与固有项都是负向结算：合计后乘 loss，再按当前值缩放，最后 clamp。
      const current = readMultipliers(config.multipliers);
      const totalMood = (impact?.mood ?? 0) + (extra?.mood ?? 0);
      const totalEnergy = (impact?.energy ?? 0) + (extra?.energy ?? 0);
      const moodLoss = evening ? 0 : -scaleDelta(-totalMood,current) * passiveDecayFactor(beforeMood);
      const energyLoss = evening ? 0 : -scaleDelta(-totalEnergy,current) * passiveDecayFactor(beforeEnergy);
      let points = clamp(beforeMood - moodLoss + recoveryMood);
      let energy = clamp(beforeEnergy - energyLoss + recoveryEnergy);
      // 晚间只允许“按小时恢复”的净增量，不把下午累计的被动扣分一次性退回来。
      if (evening) {
        points = Math.max(beforeMood, Math.min(points, beforeMood + recoveryMood));
        energy = Math.max(beforeEnergy, Math.min(energy, beforeEnergy + recoveryEnergy));
      }
      // 被动层不把状态推过 20–80；但已经由主动动作/日程必扣项推到区间外时，
      // 保持原值，让主动动作和日程仍然可以突破软边界。
      if (!evening && beforeMood >= PASSIVE_FLOOR) points = Math.max(PASSIVE_FLOOR, points);
      if (!evening && beforeEnergy >= PASSIVE_FLOOR) energy = Math.max(PASSIVE_FLOOR, energy);
      if (evening && beforeMood <= PASSIVE_CEILING) points = Math.min(PASSIVE_CEILING, points);
      if (evening && beforeEnergy <= PASSIVE_CEILING) energy = Math.min(PASSIVE_CEILING, energy);
      const valence = points/50-1;
      return {...state,energy,
        mood:{...state.mood,valence,label:moodLabel(valence)},
        pressure:{
          ...(impact ?? {}),
          mood:recoveryMood - moodLoss,
          energy:recoveryEnergy - energyLoss,
          lines,
        }};
    }
    function preview(input) {
      const draft = normalizeRules(input?.settings);
      const live = read();
      const sample = input?.sample;
      if (!object(sample) || !bounds(sample.mood,0,100) || !bounds(sample.energy,0,100) ||
          !integer(sample.minutes,15,720) || !integer(sample.activityMinutes ?? sample.minutes,0,720) ||
          !integer(sample.ownerAgo,0,2880) ||
          !integer(sample.groupAgo,0,2880) || !['work','meeting','commute','free'].includes(sample.activity) ||
          typeof sample.online !== 'boolean')
        throw stateError('invalid_pressure','请检查试算场景参数');
      const start = now();
      const activity = sample.activity === 'free' ? '' : draft.rules[sample.activity].keywords.split('、')[0];
      const end = start+Math.min(sample.minutes,sample.activityMinutes ?? sample.minutes)*minute;
      const contacts = sample.online ? ['owner','group'].map(key => ({
        key,start:start-sample[key+'Ago']*minute,end:Infinity,
      })) : [];
      const current = readMultipliers(config.multipliers);
      const scenario = settings => Array.from({length:Math.ceil(sample.minutes/15)+1},(_,i) => {
        const elapsed = Math.min(i*15,sample.minutes);
        const at = start+elapsed*minute;
        const total = contributions([{since:0,settings}],at,end > start ? [{start,end,activity}] : [],contacts);
        const moodLoss = -scaleDelta(-total.mood,current) || 0;
        const energyLoss = -scaleDelta(-total.energy,current) || 0;
        return {elapsed,mood:Math.round(clamp(sample.mood-moodLoss)),energy:Math.round(clamp(sample.energy-energyLoss)),
          lines:total.lines.map(row => ({...row,nextAt:row.nextAt === null ? null : Math.round((row.nextAt-start)/minute)}))};
      });
      return {current:scenario(live),draft:scenario(draft),currentLimits:live.limits,draftLimits:draft.limits};
    }
}
