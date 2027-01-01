import { describe, expect, it } from "vitest";
import { createSendPacer, EMAIL_SENDS_PER_SECOND } from "@/lib/cron/send-pacer";
import { virtualTime } from "./helpers/virtual-time";


describe("the email send pacer", () => {
  it("stays under Resend's default team limit of 10 requests per second", () => {
    expect(EMAIL_SENDS_PER_SECOND).toBeGreaterThan(0);
    expect(EMAIL_SENDS_PER_SECOND).toBeLessThan(10);
  });
  it("releases concurrent waiters no faster than the rate, so no one-second span holds more than the rate", async () => {
    const clock = virtualTime();
    const pacer = createSendPacer(8, clock);
    const starts: number[] = [];
    await clock.run(Promise.all(Array.from({ length: 40 }, async () => { await pacer.wait(); starts.push(clock.now()); })));
    starts.sort((a, b) => a - b);
    for (let i = 0; i < starts.length; i++) expect(starts.filter((s) => s >= starts[i] && s < starts[i] + 1000).length).toBeLessThanOrEqual(8);
    expect(starts.at(-1)).toBeCloseTo(39 * 125, 5);
  });
  it("does not delay a send that is already spaced out", async () => {
    const clock = virtualTime();
    const pacer = createSendPacer(8, clock);
    await clock.run((async () => {
      await pacer.wait();
      await clock.sleep(500);
      const before = clock.now();
      await pacer.wait();
      expect(clock.now()).toBe(before);
    })());
  });
});
