// Discrete-event clock: sleeps resolve in time order, and time only moves when every task is waiting.
export function virtualTime(start = 0) {
  let now = start;
  const timers: Array<{ at: number; seq: number; resolve: () => void }> = [];
  let seq = 0;
  const flush = () => new Promise<void>((resolve) => { setImmediate(resolve); });
  return {
    now: () => now,
    set: (t: number) => { now = t; },
    sleep: (ms: number) => new Promise<void>((resolve) => { timers.push({ at: now + Math.max(0, ms), seq: seq++, resolve }); }),
    async run<T>(work: Promise<T>): Promise<T> {
      let settled = false;
      const done = work.finally(() => { settled = true; });
      for (;;) {
        await flush();
        if (settled) return done;
        if (!timers.length) { await flush(); if (settled) return done; throw new Error("virtual time stalled with no timer pending"); }
        timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
        const next = timers.shift()!;
        now = Math.max(now, next.at);
        next.resolve();
      }
    },
  };
}
