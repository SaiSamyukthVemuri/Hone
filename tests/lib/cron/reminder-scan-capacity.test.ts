import { describe, expect, it, vi } from "vitest";
import { REMINDER_SCAN_LIMITS, runReminderScanBatch, type ReminderScanPass } from "@/lib/cron/reminder-scan-coordinator";
import { missRate, PROFILES, simulateReminderCapacity, type SimOptions, type SimResult } from "./helpers/reminder-capacity-sim";

// Synthetic studios on whole-hour US zones, 09:00-17:00 half-hour slots, 60% of clients on SMS.
// light: one practitioner at half utilisation; busy: two practitioners at 60%.
// Every send takes 600 ms, every read 150 ms, and email is paced under Resend's 10/s team limit.
const PASSES: ReminderScanPass[] = ["email24h", "email2h", "sms24h", "sms2h"];
const base = { sendMs: 600, readMs: 150, lateBookingShare: 0.05, retryableFailureShare: 0.05 } satisfies Partial<SimOptions>;

function misses(r: SimResult) {
  return {
    ...Object.fromEntries(PASSES.map((p) => [p, r[p].missed])),
    lateBookings: r.lateBookings.missed,
    retried: r.retried.missed,
    rateLimited: r.over429,
  };
}
const none = { email24h: 0, email2h: 0, sms24h: 0, sms2h: 0, lateBookings: 0, retried: 0, rateLimited: 0 };

describe("reminder capacity: 1,000 active studios with headroom (synthetic load)", () => {
  it("1,000 busy studios on a one-minute schedule, and 1,500 (a heavier load) as headroom: no reminder in any pass is missed, late bookings and one-off failures included", async () => {
    const target = await simulateReminderCapacity({ ...base, studios: 1000, profile: PROFILES.busy, cadenceMin: 1 });
    const headroom = await simulateReminderCapacity({ ...base, studios: 1500, profile: PROFILES.busy, cadenceMin: 1 });
    expect(target.appointments).toBeGreaterThan(15_000);
    expect(headroom.peakSlot).toBeGreaterThan(target.peakSlot);
    expect(headroom.appointments).toBeGreaterThan(target.appointments);
    expect({ target: misses(target), headroom: misses(headroom) }).toEqual({ target: none, headroom: none });
  }, 300_000);

  it("on today's fifteen-minute schedule, 100 light studios miss nothing", async () => {
    const r = await simulateReminderCapacity({ ...base, studios: 100, profile: PROFILES.light, cadenceMin: 15 });
    expect(misses(r)).toEqual(none);
  }, 120_000);

  it("on today's fifteen-minute schedule, 100 busy studios miss at most 5% of any pass", async () => {
    const r = await simulateReminderCapacity({ ...base, studios: 100, profile: PROFILES.busy, cadenceMin: 15 });
    for (const pass of PASSES) expect(missRate(r[pass]), pass).toBeLessThanOrEqual(0.05);
  }, 120_000);
});

describe("handling reminders side by side", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
  const now = Date.parse("2027-01-12T12:00:00.000Z");
  const startsAt = new Date(now + 24 * 3_600_000).toISOString();
  function coordinator() {
    const saved: Array<{ pass: ReminderScanPass; after: unknown }> = [];
    return {
      saved,
      port: {
        acquire: async () => "token",
        rotation: async () => ({ version: 1 as const, next: "email24h" as const, known: [] as ReminderScanPass[] }),
        checkpoint: async () => null,
        renew: async () => true,
        save: async (_t: string, pass: ReminderScanPass, state: { after: unknown }) => { saved.push({ pass, after: structuredClone(state.after) }); return true; },
        release: async () => undefined,
      } as unknown as Parameters<typeof runReminderScanBatch>[0]["coordinator"],
    };
  }
  const page = (n: number) => ids(n).map((id) => ({ id, starts_at: startsAt }));

  it("the production limits handle several reminders at once, within the per-run bounds", () => {
    expect(REMINDER_SCAN_LIMITS.concurrency).toBeGreaterThan(1);
    expect(REMINDER_SCAN_LIMITS.concurrency).toBeLessThanOrEqual(16);
    expect(REMINDER_SCAN_LIMITS.attemptsPerPass).toBeLessThanOrEqual(REMINDER_SCAN_LIMITS.maxCandidates);
  });

  it("never has more than the concurrency limit in flight, and does use it", async () => {
    let inFlight = 0, peak = 0;
    const c = coordinator();
    await runReminderScanBatch({
      coordinator: c.port, now: () => now, limits: { concurrency: 4 },
      readPage: async (pass, q) => (pass === "email24h" && !q.after ? page(20) : []),
      handle: async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 1)); inFlight--; return { kind: "processed", attempted: true }; },
    });
    expect(peak).toBe(4);
  });

  it("an unavailable claim in the middle of a group saves the cursor just before it, even when later siblings finished", async () => {
    const c = coordinator();
    const rows = page(8);
    const result = await runReminderScanBatch({
      coordinator: c.port, now: () => now, limits: { concurrency: 8 },
      readPage: async (pass, q) => (pass === "email24h" && !q.after ? rows : []),
      handle: async (_pass, row) => (row.id === rows[4].id ? { kind: "claim_unavailable", attempted: false } : { kind: "processed", attempted: true }),
    });
    expect(result).toMatchObject({ kind: "unavailable", reason: "claim_unavailable" });
    expect(c.saved.at(-1)).toEqual({ pass: "email24h", after: { startsAt, id: rows[3].id } });
  });

  it("a handler that throws in a group waits for its siblings, then fails the run without moving the cursor past the group", async () => {
    const c = coordinator();
    const rows = page(8);
    const finished: string[] = [];
    const result = await runReminderScanBatch({
      coordinator: c.port, now: () => now, limits: { concurrency: 8 },
      readPage: async (pass, q) => (pass === "email24h" && !q.after ? rows : []),
      handle: async (_pass, row) => {
        if (row.id === rows[2].id) throw new Error("synthetic handler failure");
        await new Promise((r) => setTimeout(r, 1));
        finished.push(row.id);
        return { kind: "processed", attempted: true };
      },
    });
    expect(result).toMatchObject({ kind: "unavailable", failure: { stage: "handler", category: "handler_error" } });
    expect(finished).toHaveLength(7);
    expect(c.saved.filter((s) => s.pass === "email24h")).toEqual([]);
  });

  it("an out-of-order row is refused before any row of its group is handled", async () => {
    const c = coordinator();
    const rows = page(4);
    const handle = vi.fn(async () => ({ kind: "processed" as const, attempted: true }));
    const result = await runReminderScanBatch({
      coordinator: c.port, now: () => now, limits: { concurrency: 8 },
      readPage: async (pass, q) => (pass === "email24h" && !q.after ? [rows[0], rows[2], rows[1], rows[3]] : []),
      handle,
    });
    expect(result).toMatchObject({ kind: "unavailable", failure: { category: "invalid_row" } });
    expect(handle).not.toHaveBeenCalled();
  });

  it("the per-pass attempt cap sizes the last group, so a pass never exceeds it", async () => {
    const c = coordinator();
    const handle = vi.fn(async () => ({ kind: "processed" as const, attempted: true }));
    await runReminderScanBatch({
      coordinator: c.port, now: () => now, limits: { concurrency: 8, attemptsPerPass: 10 },
      readPage: async (pass, q) => (pass === "email24h" ? page(40).filter((r) => !q.after || r.id > q.after.id).slice(0, q.limit) : []),
      handle,
    });
    expect(handle).toHaveBeenCalledTimes(10);
  });
});
