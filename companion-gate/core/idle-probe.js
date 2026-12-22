// One instance per monitored session. The caller observes host activity and
// drives polling. This module never wakes an agent or starts a timer itself.
export function createIdleProbe({ graceMs, periodMs, now = () => performance.now() }) {
  if (!Number.isSafeInteger(graceMs) || graceMs < 0 ||
      !Number.isSafeInteger(periodMs) || periodMs <= 0) {
    throw new RangeError('空闲缓冲须为非负毫秒，提问周期须为正毫秒');
  }
  let due = null;
  let graceUntil = null;
  let running = null;
  let generation = 0;
    let pausedAt = null;
  return {
    get generation() { return generation; },
    get pastGrace() { return graceUntil !== null && pausedAt === null && now() >= graceUntil; },
    remaining() { if (due === null) return null; const ref = pausedAt === null ? now() : pausedAt; return Math.max(0, Math.ceil(due - ref)); },   // paused => freeze remaining
    configure(options) {
      graceMs = options.graceMs;
      periodMs = options.periodMs;
      this.activity();
    },
          // 2026-12-04 主人要求：窗口忙时"暂停"而不是"重置"，保证计时连续性
      pause() {
        if (pausedAt !== null) return;
        pausedAt = now();
      },
      resume() {
        if (pausedAt === null) return;
        const delta = now() - pausedAt;
        pausedAt = null;
        if (due !== null) due += delta;
        if (graceUntil !== null) graceUntil += delta;
      },
      get paused() { return pausedAt !== null; },
activity() {
      generation++;
      due = null;
      graceUntil = null;
      running?.abort();
    },
    // Capture generation before waiting for the host idle barrier.
    observeIdle(observedGeneration) {
      if (observedGeneration !== generation) return;
      if (graceUntil === null) graceUntil = now() + graceMs;
      if (due === null) due = graceUntil + periodMs;
    },
    begin() {
      // 暂停期间即使已经到点也不能开新回合：窗口/真人回合还在占用，
      // 等 resume（turn/end）后下一次 tick 再激活。否则「到点但活跃」会
      // 在暂停中抢跑，和 pause 的语义矛盾。
      if (running || pausedAt !== null || due === null || now() < due) return null;
      running = new AbortController();
      return running.signal;
    },
    forceBegin() {
      // 随机事件等高优先触发：跳过剩余倒计时立即开回合，但依然尊重 running/paused 互斥。
      if (running || pausedAt !== null) return null;
      running = new AbortController();
      return running.signal;
    },
    finish(signal, periods = 1) {
      if (!running || running.signal !== signal) return;
      if (!signal.aborted) due = now() + periodMs * periods;
      running = null;
      // 2026-12-05：本轮到点/作废后，下一轮从 finish 的此刻重新锚定，
      // 忙时留下的暂停点已经失去意义。不清掉的话 resume() 会把整轮时长
      // 再加一次（暂停多久，下一轮就晚多久）。
      pausedAt = null;
    },
  };
}
