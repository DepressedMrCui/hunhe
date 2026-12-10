import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const ownerToneHint = [
  '【主人对话·隐藏评价】对方不知道你的日程。回复前先调用一次 companion_owner_tone，',
  '按当前隐秘处境判断对方这句话有没有踩中、受不受用（-2..3），并给有限的心情/精力增减；',
  '然后照常回话。正文不要出现分数、心理标签、日程报备或时间流水；只漏体感、环境、半截话。',
  '心里越受用嘴上越别扭：3 分要否认/嫌弃但把他的建议听进去，-1/-2 防御变硬；精力不足时句子更短。',
].join('\n');

// 主人对话的被动恢复预算。2026-12-09：日心情上限从 8 提到 23（+15 点，
// 约等于多给 15 次轻量评分机会）；小时上限同步放宽，避免一天只能回一点。
const TONE_LIMITS = Object.freeze({
  hourMood:30,
  hourEnergy:3,
  dayMood:30,
  dayEnergy:4,
});

// 主人主动对话的“事后评价”：模型在回复前调用一次，把理解写进工具参数，
// 不把分数/心理标签写进聊天正文。这里只做校验、上限和落账。
export function mountOwnerToneTool(ctx, {
  writes, stateDir, testSessionId, probe, sessions, report = () => {},
}) {
  if (!writes || typeof ctx.tools?.register !== 'function') return;
  const file = join(stateDir ?? '.', 'owner-tone.json');
  const nowKey = () => {
    const row = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Shanghai',
      year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', hourCycle:'h23' })
      .formatToParts(new Date());
    const get = type => row.find(part => part.type === type)?.value ?? '';
    return { date:get('year') + '-' + get('month') + '-' + get('day'), hour:get('hour') };
  };
  const read = () => {
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
  };
  const clamp = (value, low, high) => Math.max(low, Math.min(high, Number.isFinite(Number(value)) ? Number(value) : 0));

  ctx.tools.register({
    name:'companion_owner_tone',
    description:'主人主动发来消息时，在回复前调用一次：按当前隐秘处境和傲娇性格评价这句话，并把真实受用程度转成有限的心情/精力增减。工具结果只给你自己看，不会出现在聊天里。评分范围 -2..3；mood_delta -3..3，energy_delta -2..2；一轮最多 mood ±3 / energy ±2。',
    parameters:{type:'object',additionalProperties:false,required:['score','cue_hit','mood_delta','energy_delta','tsundere_shift'],
      properties:{
        score:{type:'integer',minimum:-2,maximum:3,description:'合心意总分：-2 踩雷，0 无感，1–2 受用，3 正中红心'},
        cue_hit:{type:'string',maxLength:180,description:'是否猜中当前日程/处境，以及原因；只给自己看'},
        mood_delta:{type:'number',minimum:-3,maximum:3,description:'心情变化点'},
        energy_delta:{type:'number',minimum:-2,maximum:2,description:'精力变化点；只有真的照顾到休息/吃东西等才给正分'},
        tsundere_shift:{type:'string',maxLength:120,description:'一句真实心理，用于决定下一句怎么嘴硬'},
      }},
    output:{schema:{type:'object',properties:{},additionalProperties:true},
      render(_args,result){ return [{type:'text',text:JSON.stringify(result)}]; }},
    execute(input, exec) {
      const agent = exec?.agent;
      if (!agent || agent.session?.id !== testSessionId)
        return {ok:false,code:'forbidden',error:'只允许主会话使用'};
      const state = sessions.get(agent.session);
      if (!state || state.turn == null)
        return {ok:false,code:'forbidden',error:'不在正常对话回合'};
      if (probe?.probeTurn?.(state.turn, agent.session.id))
        return {ok:false,code:'forbidden',error:'探针/动作回合不评估被动恢复'};
      const score = clamp(input?.score, -2, 3);
      let mood = clamp(input?.mood_delta, -3, 3);
      let energy = clamp(input?.energy_delta, -2, 2);
      // 评分和增减方向必须大体一致，避免“心里 3 分却扣 3 点”这种反着写的表格。
      if (score >= 1 && mood < 0) mood = 0;
      if (score >= 1 && energy < 0) energy = 0;
      if (score <= -1 && mood > 0) mood = 0;
      if (score <= -1 && energy > 0) energy = 0;
      const key = nowKey();
      const last = read();
      const sameDay = last.date === key.date ? last : { date:key.date, hour:key.hour, hourMood:0, hourEnergy:0, dayMood:0, dayEnergy:0 };
      const room = (value, used, cap) => value > 0 ? Math.max(0, Math.min(value, cap - used)) : Math.max(value, -cap - used);
      // 单轮已经在上面夹到 ±3/±2；再给每个小时/每天一层被动预算，避免连聊刷满。
      mood = room(mood, sameDay.hourMood, TONE_LIMITS.hourMood);
      energy = room(energy, sameDay.hourEnergy, TONE_LIMITS.hourEnergy);
      mood = room(mood, sameDay.dayMood, TONE_LIMITS.dayMood);
      energy = room(energy, sameDay.dayEnergy, TONE_LIMITS.dayEnergy);
      if (!mood && !energy) {
        return {ok:true,applied:{mood:0,energy:0},score,
          note:'被动预算已用完或本轮无有效增减'};
      }
      const eventId = 'owner-tone/' + String(exec.callId ?? state.turn)
        + '/' + String(state.turn);
      try {
        writes.applyEvent({
          eventId, kind:'owner.chat', occurredAt:Date.now(),
          source:{ moduleId:'owner', operationId:eventId, stage:'committed' },
          facts:{ delta:{mood,energy}, score,cue_hit:String(input?.cue_hit ?? '').slice(0,180),
            tsundere_shift:String(input?.tsundere_shift ?? '').slice(0,120) },
        });
        const next = {
          date:key.date, hour:key.hour,
          hourMood:sameDay.hourMood + Math.max(0,mood),
          hourEnergy:sameDay.hourEnergy + Math.max(0,energy),
          dayMood:sameDay.dayMood + Math.max(0,mood),
          dayEnergy:sameDay.dayEnergy + Math.max(0,energy),
        };
        mkdirSync(dirname(file), { recursive:true });
        writeFileSync(file, JSON.stringify(next), 'utf8');
        return {ok:true,applied:{mood,energy},score,
          note:score >= 2 ? '很受用，但嘴上要别扭' : score <= -1 ? '踩雷，外壳变硬' : '正常接住'};
      } catch (error) {
        report('owner-tone', error);
        return {ok:false,code:'save_failed',error:'被动评价没有落账，按普通对话继续'};
      }
    },
  });
}
