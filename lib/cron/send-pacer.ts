// Resend allows 10 requests per second per team by default, shared with every other email the app sends.
export const EMAIL_SENDS_PER_SECOND = 8;

export type SendPacer = { wait(): Promise<void> };

export function createSendPacer(
  perSecond: number,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> } = {
    now: Date.now,
    sleep: (ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }),
  },
): SendPacer {
  const gapMs = 1000 / perSecond;
  let next = -Infinity;
  return {
    async wait() {
      const at = Math.max(clock.now(), next);
      next = at + gapMs;
      const delay = at - clock.now();
      if (delay > 0) await clock.sleep(delay);
    },
  };
}
