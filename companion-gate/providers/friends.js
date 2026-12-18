import { randomUUID } from 'node:crypto';
import { object, openState, operationKey, signature, stateError, textValue } from './state.js';

const hour = 3_600_000;
const day = 24 * hour;
const clamp = value => Math.max(-10,Math.min(10,value));
const clean = value => String(value ?? '').normalize('NFKC').toLowerCase();
export const qqId = value => /^\d{5,15}$/u.test(String(value ?? '')) ? String(value) : '';
export function validAddress(name) {
  return typeof name==='string' && name===name.trim() && [...name].length<=24 &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ·._'’-]*$/u.test(name) && !/^\d{5,}$/u.test(name);
}
const cardId = qq => operationKey('friend',qq).slice(0,32);
export const interactionRules = {
  attack:{delta:-4,mood:-4,energy:-2},
  crude:{delta:-2,mood:-2,energy:-1},
  wrong_name:{delta:-1,mood:-1,energy:-1},
  missed_appointment:{delta:-3,mood:-5,energy:-2},
  helped:{delta:2},
  apology:{delta:2},
  praise:{delta:1.5},
  // 普通聊天：每次只涨一点，靠次数慢慢熟；骂人/开黄腔仍走上面的高权重负分。
  chat:{delta:0.05},
};
const safeLine = (value,max) => [...String(value ?? '').replace(/[\r\n\u0000-\u001f\u2028\u2029【】]/gu,' ').trim()].slice(0,max).join('');

function labels(values) {
  if (!Array.isArray(values) || values.length > 16) throw stateError('invalid_input','别名和标签最多填写 16 项');
  return [...new Set(values.map(value => textValue(value,40,'别名或标签')))];
}

export function openFriends(config) {
  const store = openState({...config,conversationKey:'friend-book/v1'});
  const configuredOwner = qqId(config.ownerQQ);
  // 用户的首选称呼单独存放，不创建好友卡，也不参加普通好友搜索和导入。
  const addressKey = owner => operationKey('owner-address',config.conversationKey,qqId(owner)||configuredOwner||'local');
  const address = (data,key) => data.get('owner-address',key) ?? {name:'',revision:0,updatedAt:null,source:''};
  const baseHalfLife = config.friends?.halfLifeH ?? 6;
  if (!Number.isFinite(baseHalfLife) || baseHalfLife <= 0) throw stateError('invalid_config','友人账互动半衰期必须为正数');
  const isOwner = (data,qq) => qq === configuredOwner || !!data.get('owner',qq);

  // 社交评价只取本人的卡片。私下备注不参与推断，也不进入公开提示词。
  function attitude(card,score) {
    if (!card || card.archived) return '正常';
    if (['讨厌','正常','熟人'].includes(card.attitude)) return card.attitude;
    const labels = [card.tier,card.relation];
    if (score <= -3 || labels.some(s=>['讨厌','敌对','疏远','冷淡'].includes(s))) return '讨厌';
    if (score >= 5 || labels.some(s=>['熟人','好友','朋友','亲近'].includes(s))) return '熟人';
    return '正常';
  }

  function recentAffinity(data,card,at) {
    const recent = data.rows('interaction/' + card.id).filter(row => row.at <= at && at - row.at <= 120 * row.halfLifeH * hour)
      .reduce((sum,row) => sum + row.delta * 2 ** (-(at-row.at)/(row.halfLifeH*hour)),0);
    return {effectiveAffinity:Math.round(clamp(card.affinity + recent)*100)/100,
      recentAffinity:Math.round(recent*100)/100};
  }

  function save(data,command,actor,operationId,now) {
    const {op,id,patch,ifRevision} = command;
    if (!object(patch) || !Object.keys(patch).length ||
        Object.keys(patch).some(key => !['qq','name','aliases','tags','relation','note','affinity','affinityDelta','tier','archived','attitude'].includes(key)))
      throw stateError('invalid_input','请填写有效的人物卡字段');
    const editing = op === 'set';
    if (!(editing ? typeof id === 'string' && Number.isSafeInteger(ifRevision) && patch.qq === undefined
      : op === 'append' && id === undefined && ifRevision === undefined))
      throw stateError('invalid_input','新建使用 QQ 号，编辑使用人物 ID 和最新版本');
    const existing = editing ? data.get('friend',id) : null;
    if (editing && !existing) throw stateError('not_found','找不到人物卡',404);
    const peer = actor.peer?.qq;
    const qq = existing?.qq || qqId(peer ?? patch.qq);
    if (!qq || isOwner(data,qq)) throw stateError('invalid_person','请使用有效的非主人 QQ 身份');
    if (peer && (peer !== qq || patch.qq !== undefined && qqId(patch.qq) !== peer ||
        Object.keys(patch).some(key => !['qq','note','affinityDelta'].includes(key))))
      throw stateError('forbidden','当前回合可记录当前对话对象的备注或调整好感',403);
    const key = cardId(qq);
    const old = existing ?? data.get('friend',key);
    const fingerprint = signature([command,actor.kind,peer ?? null]);
    const prior = data.get('operation',operationId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw stateError('operation_conflict','该操作号已用于其他内容',409);
      return {...prior.result,repeated:true};
    }
    if (editing && existing.revision !== ifRevision) throw stateError('revision_conflict','请读取人物卡的最新版本',409);
    if (!editing && old) throw stateError('already_exists','这个 QQ 已有人物卡，请读取后编辑',409);
    if (peer && old?.archived) throw stateError('forbidden','此人物卡已归档',403);
    if (patch.affinityDelta !== undefined && (patch.affinity !== undefined ||
        !Number.isFinite(patch.affinityDelta) || Math.abs(patch.affinityDelta) > 1))
      throw stateError('invalid_affinity','好感增量须为 -1 至 +1');
    const base = old?.affinity ?? 0;
    const affinity = patch.affinityDelta === undefined ? patch.affinity ?? base :
      Math.round(clamp(base+patch.affinityDelta)*100)/100;
    const trusted = ['panel','import'].includes(actor.kind);
    if (patch.attitude!==undefined && (!trusted || !['自动','讨厌','正常','熟人'].includes(patch.attitude)))
      throw stateError('invalid_input','请在友人账选择有效的社交评价');
    if (!Number.isFinite(affinity) || Math.abs(affinity) > 10 || !trusted && Math.abs(affinity-(old?.affinity ?? 0)) > 1)
      throw stateError('invalid_affinity',trusted ? '好感范围为 -10 至 +10' : '会话每次可调好感至多 1 点');
    if (!trusted && affinity !== base) {
      const adjustment = data.get('affinity-adjustment',key);
      const reference = adjustment && now - adjustment.at < day ? adjustment : {at:now,start:old?.affinity ?? 0};
      if (Math.abs(affinity - reference.start) > 1)
        throw stateError('affinity_limit','她对同一人物的手动好感调整在 24 小时内限 1 点');
      data.put('affinity-adjustment',key,reference);
    }
    if (patch.archived !== undefined && typeof patch.archived !== 'boolean') throw stateError('invalid_input','归档状态无效');
    const entryNote = textValue(patch.note ?? old?.note ?? '',2000,'人物备注',true);
    const note = peer && old?.note && patch.note !== undefined
      ? textValue([old.note,entryNote].filter(Boolean).join('\n'),2000,'人物备注') : entryNote;
    const saved = {
      id:key,qq,affinity,revision:(old?.revision ?? 0)+1,updatedAt:now,
      createdAt:old?.createdAt ?? now,
      name:textValue(patch.name ?? old?.name ?? (safeLine(actor.peer?.name,32) || qq),40,'姓名'),
      aliases:patch.aliases === undefined ? old?.aliases ?? [] : labels(patch.aliases),
      tags:patch.tags === undefined ? old?.tags ?? [] : labels(patch.tags),
      note,
      attitude:patch.attitude ?? old?.attitude ?? '自动',
      tier:textValue(patch.tier ?? old?.tier ?? '',40,'亲疏分档',true),
      relation:textValue(patch.relation ?? old?.relation ?? '',200,'关系说明',true),
      archived:patch.archived ?? old?.archived ?? false,
    };
    const result = {ok:true,status:'saved',operationId,itemId:key,revision:saved.revision,appliedAt:now,saved};
    data.put('friend',key,saved);
    data.put('operation',operationId,{fingerprint,result,audit:{actor,previous:old}});
    return result;
  }

  return {
    ownerAddress(owner) {
      return store.read(data=>address(data,addressKey(owner)));
    },
    setOwnerAddress(owner,name,source,revision) {
      if(name!==''&&!validAddress(name))throw stateError('invalid_input','称呼限 1–24 个字，请勿填写账号、指令或特殊符号');
      if(!['本地对话','QQ 私聊','手动修正'].includes(source))throw stateError('invalid_input','称呼来源无效');
      return store.write(data=>{
        const key=addressKey(owner),old=address(data,key);
        if(old.revision!==revision)throw stateError('revision_conflict','称呼已有变化，请刷新再试',409);
        if(old.name===name)return old;
        const value={name,source,revision:revision+1,updatedAt:Date.now()};
        data.put('owner-address',key,value);
        return value;
      });
    },
    observeOwner(qq) {
      if (!qqId(qq) || qq === configuredOwner) return;
      if (store.read(data => isOwner(data,qq))) return;
      store.write(data => data.put('owner',qq,true));
    },
    touch({qq,name,at = Date.now(),eventId,create = false,passive = false} = {}) {
      const id = qqId(qq);
      if (!id) return {ignored:true};
      const key = cardId(id);
      const event = String(eventId ?? operationKey('friend-chat',id,at));
      return store.write(data => {
        if (isOwner(data,id)) return {ignored:true};
        const prior = data.get('chat-result',event);
        if (prior) return prior;
        let card = data.get('friend',key);
        // 群里没被点名、又还没有人物卡的人不自动建档，避免友人账被路人塞满；
        // 私聊/被点名的第一条消息才建档。已有卡的人无论是否点名都照常计数。
        if (!card && !create) {
          const ignored = {ignored:true,reason:'no-card'};
          data.put('chat-result',event,ignored);
          return ignored;
        }
        if (!card) card = save(data,{op:'append',patch:{qq:id,name:safeLine(name,32) || id,
          ...(passive?{tier:'二级 · 点头之交'}:{})}},
          {kind:'event',sourceRef:event},operationKey('friend-chat-card',event),at).saved;
        if (passive) {
          const count=(data.get('visits',key)?.count??0)+1;
          data.put('visits',key,{count,lastAt:at});
          const result={ok:true,personId:key,name:card.name,count,due:false,chatDelta:0};
          data.put('chat-result',event,result);
          return result;
        }
        const old = data.get('chat',key) ?? {count:0,lastAt:0,summaryAt:0};
        const count = (Number.isFinite(old.count) ? old.count : 0) + 1;
        const every = Math.max(3,Math.trunc(Number(config.friends?.summaryEvery) || 8));
        const due = count - (Number.isFinite(old.summaryAt) ? old.summaryAt : 0) >= every;
        data.put('chat',key,{count,lastAt:at,summaryAt:due ? count : (old.summaryAt ?? 0)});
        // 普通聊天的小幅好感写进 interaction 行，和攻击/道歉共用同一套半衰期。
        const delta = Number.isFinite(config.friends?.chatDelta) ? clamp(config.friends.chatDelta) : 0.05;
        const interaction = operationKey('friend-chat',key,event);
        if (!data.get('interaction/' + key,interaction)) {
          data.put('interaction/' + key,interaction,{personId:key,at,delta,scope:'chat',
            halfLifeH:baseHalfLife,affinityAtEvent:card.affinity,multiplier:1,mood:0,energy:0});
        }
        const result = {ok:true,personId:key,name:card.name,count,due,chatDelta:delta};
        data.put('chat-result',event,result);
        return result;
      });
    },
    update(command,actor,operationId = randomUUID()) {
      return store.write(data => save(data,command,actor,operationId,Date.now()));
    },
    import(legacy,ownerQQ) {
      const rows = Array.isArray(legacy) ? legacy : legacy?.people;
      if (!Array.isArray(rows) || !rows.length || rows.length > 300)
        throw stateError('invalid_input','请选择含 1–300 张人物卡的 friends.json');
      const now = Date.now();
      return store.write(data => {
        const owner = qqId(ownerQQ);
        if (ownerQQ && !owner) throw stateError('invalid_person','主人 QQ 号格式无效');
        if (owner) data.put('owner',owner,true);
        let imported = 0, skipped = 0;
        for (const row of rows) {
          const qq = qqId(row?.qq);
          if (!qq) throw stateError('invalid_person','人物卡缺少有效 QQ 号');
          if (isOwner(data,qq) || data.get('friend',cardId(qq))) { skipped++; continue; }
          const fields = ['name','affinity','aliases','tags','note','relation','tier','attitude'];
          const patch = Object.fromEntries(fields.filter(key => row[key] != null).map(key => [key,row[key]]));
          save(data,{op:'append',patch:{...patch,qq}},{kind:'import'},operationKey('import',qq),now);
          imported++;
        }
        return {imported,skipped};
      });
    },
    socialAttitude(qq) {
      return store.read(data=>{
        const card=data.get('friend',cardId(qq));
        if(!card || isOwner(data,qq))return '正常';
        return attitude(card,recentAffinity(data,card,Date.now()).effectiveAffinity);
      });
    },
    list({id,query = '',peer} = {}) {
      return store.read(data => {
        if (peer) {
          const key = cardId(peer.qq);
          if (id && id !== key || query && clean(query) !== clean(peer.name) && query !== peer.qq) return [];
          const card = data.get('friend',key);
          if (card && !card.archived && !isOwner(data,peer.qq))
            return [{id:key,revision:card.revision,name:safeLine(peer.name,32)}];
          return [];
        }
        const term = clean(query).trim();
        const rows = id ? [data.get('friend',id)].filter(Boolean) : data.rows('friend');
        return rows.filter(card => !isOwner(data,card.qq) && (!term ||
          [card.qq,card.name,...card.aliases,...card.tags].some(value => clean(value).includes(term))))
          .sort((a,b) => Number(a.archived)-Number(b.archived) || b.updatedAt-a.updatedAt)
          .slice(0,300).map(card => {
            const affinity=recentAffinity(data,card,Date.now());
            return {...card,...affinity,visits:data.get('visits',card.id),socialAttitude:attitude(card,affinity.effectiveAffinity)};
          });
      });
    },
    observe(event) {
      const {eventId,occurredAt:at,facts} = event;
      return store.write(data => {
        const prior = data.get('interaction-result',eventId);
        if (prior) return prior;
        const key = cardId(facts.qq);
        const existing = data.get('friend',key);
        if (isOwner(data,facts.qq) || existing?.archived) {
          const result = {ignored:true};
          data.put('interaction-result',eventId,result);
          return result;
        }
        const card = existing ?? save(data,{op:'append',patch:{qq:facts.qq,name:safeLine(facts.name,32) || facts.qq}},
          {kind:'event',sourceRef:eventId},operationKey('friend-event-card',eventId),at).saved;
        const {effectiveAffinity} = recentAffinity(data,card,at);
        const multiplier = 1 - effectiveAffinity * (effectiveAffinity < 0 ? 0.05 : 0.025);
        const {delta,mood,energy} = event.rule;
        const result = {personId:key,at,delta,scope:event.scope,halfLifeH:event.rule.halfLifeH,affinityAtEvent:effectiveAffinity,
          multiplier,mood:(mood ?? 0)*multiplier,energy:(energy ?? 0)*multiplier};
        data.put('interaction/' + key,eventId,result);
        data.put('interaction-result',eventId,result);
        return result;
      });
    },
    rule(kind) { return {...interactionRules[kind],halfLifeH:baseHalfLife}; },
  };
}

export function interactionEvent(row) {
  if (!row.id || !row.peer || row.owner || !row.direct || !row.at || row.at > Date.now()) return null;
  let body = row.text.trim();
  if (row.addressedAs && body.startsWith(row.addressedAs)) body = body.slice(row.addressedAs.length).replace(/^[，,：:、\s]+/u,'');
  if (/^[「“"']|例如|引用|他说|她说|怎么说|什么意思/u.test(body)) return null;
  let tone;
  if (/^(?:你(?:(?:就是|是|真是|真)?(?:个|这个)?)?\s*)?(?:傻[逼比屄子瓜]|煞笔|智障|脑残|弱智|废物|滚蛋|滚开|去死|狗东西)[。！!，,\s]*$/iu.test(body)) tone = 'attack';
  else if (/^(?:小肥鱼|肥鱼妹妹|鲸鱼妹妹|大鱼鱼|肥鱼酱)(?:[，,。！!\s]|$)/u.test(body)) tone = 'wrong_name';
  else if (/(?:睡你|上你|约炮|裸照|开房|脱衣|摸你|亲你|抱你|调戏你|想草|操你)/u.test(body) &&
    body.length <= 80) tone = 'crude';
  else if (/^(?:对不起|抱歉|我错了|是我不好|原谅我|我保证|以后不会|再也不会|不会再|说到做到)/u.test(body) &&
    body.length <= 80) tone = 'apology';
  else if (/^你(?:好|真|很|太)?(?:可爱|厉害|温柔|漂亮|靠谱|棒|好看)(?:了|啊|呀|诶)?[。！!\s]*$/u.test(body)) tone = 'praise';
  if (!tone) return null;
  const id = operationKey('relation.interaction',row.peer,row.id);
  return {eventId:id,kind:'relation.interaction',occurredAt:row.at,
    source:{moduleId:'friends',operationId:id,stage:'committed'},
    facts:{qq:row.peer,name:safeLine(row.sender,32) || row.peer,tone}};
}

export function friendBlocks({rows,ownerView,book}) {
  const cards = book.list().filter(card => !card.archived);
  const byQq = new Map(cards.map(card => [String(card.qq), card]));
  const toneOf = card => {
    const view = [card.tier,card.relation,card.note].filter(Boolean).join(' ');
    if (card.effectiveAffinity <= -5)
      return '冷淡，可以不接他的请求；只回必要的一句';
    if (card.effectiveAffinity <= -3 || /疏远|冷淡|敌对|不喜|讨厌|烦|别理|少惹/u.test(view))
      return '简短、克制，可以少解释';
    if (/收着点|客气|温和|别开玩笑|正经/u.test(view))
      return '客气一点，别开玩笑过头';
    if (card.effectiveAffinity >= 5 || /亲近|喜欢|好友|朋友|熟人|宠|乖/u.test(view))
      return '可以放松一点';
    return '按平时的语气';
  };
  const detail = (card,withNote) => {
    const bits = ['好感 ' + card.effectiveAffinity];
    if (card.relation) bits.push('关系 ' + safeLine(card.relation,60));
    if (card.tier) bits.push('分档 ' + safeLine(card.tier,20));
    // 私下备注只在主人视角/私聊注入；群聊只给关系、分档和语气，避免把
    // 只给主人看的评价带进可能被复述的上下文。
    if (withNote && card.note) bits.push('看法 ' + safeLine(card.note,60));
    return bits.join(' · ');
  };
  const lines = [];
  const seen = new Set();
  const push = (prefix,card,alias = '') => {
    if (!card || seen.has(card.id)) return;
    seen.add(card.id);
    const cardName = safeLine(card.name,28);
    const shown = alias && clean(alias) !== clean(card.name)
      ? safeLine(alias,24) + '｜' + cardName : cardName;
    lines.push(prefix + shown + '（' + detail(card,ownerView) + '）· 语气：' + toneOf(card));
  };
  // 1) 发言人本人：当前回合里说过话的人都带上人物卡，不只最后一条。
  for (const row of rows) {
    if (!row?.peer || row.owner) continue;
    const card = byQq.get(String(row.peer)) ??
      cards.find(item => [item.name,...item.aliases].some(name => clean(name) === clean(row.sender)));
    push('【说话人】', card, row.sender);
  }
  // 2) 被提到的名字：主人、群友、发言者文本都算；不只看最后 3 条，也不只主人视角。
  //    这是内部 system 提示，不会原样发到 QQ。
  const text = clean(rows.map(row => row.text ?? '').join('\n'));
  if (text) {
    const hits = cards.map(card => {
      const names = [card.name,...card.aliases].map(clean).filter(value => value.length >= 2 && text.includes(value));
      const tags = [...new Set(card.tags.map(clean))].filter(tag => tag.length >= 2 && text.includes(tag));
      const number = (text.match(/\d+/gu) ?? []).includes(card.qq);
      const name = names.sort((a,b) => b.length-a.length)[0];
      return {card,match:number ? card.qq : name,weight:number ? 3 : name ? 2 : tags.length >= 2 ? 1 : 0,tags};
    });
    const selected = hits.filter(hit => hit.weight && !hits.some(other => other !== hit && (
      hit.weight === 2 && other.match === hit.match && other.weight === 2 ||
      hit.weight === 1 && hit.tags.every(tag => other.tags.includes(tag)))))
      .sort((a,b) => Math.abs(b.card.effectiveAffinity)-Math.abs(a.card.effectiveAffinity) || b.weight-a.weight)
      .slice(0,3);
    for (const {card} of selected) push('【提到】', card);
  }
  const fitting = [];
  for (const line of lines) if ([...fitting.concat(line).join('\n')].length <= 600) fitting.push(line);
  return fitting.join('\n');
}
