import { openLife } from '../providers/life.js';
import { openWhale } from '../providers/whale.js';
import { calendarHint } from './calendar-tools.js';

export function bindFeatures(config, recentActivity = () => '', report = () => {}) {
  const base = openLife(config);
  const writes = config.stateService;
  const pressure = config.pressureService;
  const life = writes ? {...base,
    at(now = new Date()) {
      const state = base.at(now);
      try {
        const affected = writes.affect(state,+now);
        const composed = pressure?.modify(affected,+now,base) ?? affected;
        const saved = writes.life(+now);
        if (!saved?.active) return composed;
        const current = {...state.current,activity:saved.activity + (saved.place ? ' · ' + saved.place : '')};
        return {...composed,current,remaining:Math.min(state.remaining,Math.ceil((saved.until - +now) / 60_000))};
      } catch (error) { report('life.state',error); return state; }
    },
  } : base;
  const whale = openWhale({...config,localMemory:writes});
  const feature = (id, render) => ({ id, render(matches) {
    try { return render(matches); } catch (error) { report(id, error); return ''; }
  } });
  const features = [
    feature('calendar.guide', () => calendarHint),
    feature('schedule.preview', matches => life.schedule(life.at(), matches.some(m => m.includes('明天')))),
    feature('life.mood', () => life.mood(life.at())),
    feature('whale.search', matches => {
      const {facts, association} = whale.recall(matches);
      const lines = rows => rows.map(hit => '[' + hit.sourceRef + '] ' + hit.text).join('\n');
      if (facts.length) return {text:'【小鲸鱼记忆·资料】\n' + lines(facts), hits:facts.map(hit => hit.id)};
      if (association.length) return '【小鲸鱼联想回忆·资料】\n常规回忆为空，以下为联想回忆，仅作相关背景。\n' + lines(association);
      return '';
    }),
    feature('whale.recent', () => {
      const lines = whale.recent(undefined,undefined,false,true).map(hit => '[' + hit.sourceRef + '] ' + hit.text);
      const last = recentActivity();
      if (last) lines.unshift(last);
      return lines.length ? '【近期活动·资料】\n' + lines.join('\n') : '';
    }),
  ];
  return { features, life, whale };
}
