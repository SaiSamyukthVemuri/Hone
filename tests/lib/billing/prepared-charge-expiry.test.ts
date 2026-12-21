import { describe, expect, it, vi } from "vitest";

// Sam, 16 Dec 2026 (#2301): an abandoned, unsubmitted prepared charge expires
// after 24 hours. Expiry is recorded, never a deletion, and nothing that may
// already have reached Stripe ever expires.
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
const { PREPARED_CHARGE_TTL_MS, isPreparedChargeExpired, expireStalePreparedCharges, PREPARED_CHARGE_EXPIRED_REASON } =
  await import("@/lib/billing/prepared-charge-expiry");

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const at = (msBefore: number) => new Date(NOW - msBefore).toISOString();
const DAY = 24 * 60 * 60 * 1000;

describe("isPreparedChargeExpired", () => {
  it("is 24 hours", () => expect(PREPARED_CHARGE_TTL_MS).toBe(DAY));
  it("a ready charge one millisecond short of 24 hours is not expired", () => {
    expect(isPreparedChargeExpired({ status: "ready", created_at: at(DAY - 1) }, NOW)).toBe(false);
  });
  it("a ready charge at exactly 24 hours is expired", () => {
    expect(isPreparedChargeExpired({ status: "ready", created_at: at(DAY) }, NOW)).toBe(true);
  });
  it.each(["pending_stripe", "succeeded", "failed", "blocked", "cancelled", "processing", "disputed", "unknown"])(
    "%s never expires, however old",
    (status) => expect(isPreparedChargeExpired({ status, created_at: at(400 * DAY) }, NOW)).toBe(false),
  );
  it("a ready charge with an unreadable creation time does not expire", () => {
    expect(isPreparedChargeExpired({ status: "ready", created_at: null }, NOW)).toBe(false);
    expect(isPreparedChargeExpired({ status: "ready", created_at: "not a date" }, NOW)).toBe(false);
  });
});

describe("expireStalePreparedCharges", () => {
  function fakeAdmin(result: { data: unknown; error: unknown }) {
    const calls: string[] = [];
    let patch: Record<string, unknown> = {};
    const q: Record<string, unknown> = {};
    q.update = (p: Record<string, unknown>) => { patch = p; calls.push("update"); return q; };
    q.eq = (c: string, v: unknown) => { calls.push(`${c}=${v}`); return q; };
    q.lte = (c: string, v: unknown) => { calls.push(`${c}<=${v}`); return q; };
    q.select = () => Promise.resolve(result);
    const admin = { from: (t: string) => { calls.push(`from ${t}`); return q; } };
    return { admin, calls, patch: () => patch };
  }

  it("records the expiry as a cancellation of ready rows older than 24 hours, and deletes nothing", async () => {
    const f = fakeAdmin({ data: [{ id: "a1" }], error: null });
    const r = await expireStalePreparedCharges(f.admin as never, { studioId: "s1", sessionId: "sess1" }, NOW);
    expect(r).toEqual({ ok: true, expired: 1 });
    expect(f.calls).toEqual(expect.arrayContaining([
      "from payment_charge_attempts", "update", "studio_id=s1", "session_id=sess1", "status=ready",
      `created_at<=${at(DAY)}`,
    ]));
    expect(f.patch()).toEqual({
      status: "cancelled",
      cancelled_at: new Date(NOW).toISOString(),
      cancelled_by_practitioner_id: null,
      cancelled_reason: PREPARED_CHARGE_EXPIRED_REASON,
    });
    expect(Object.keys(f.patch())).not.toContain("amount_cents");
  });

  it("scopes by attempt, or by appointment and reason, when asked", async () => {
    const byAttempt = fakeAdmin({ data: [], error: null });
    await expireStalePreparedCharges(byAttempt.admin as never, { studioId: "s1", attemptId: "a9" }, NOW);
    expect(byAttempt.calls).toEqual(expect.arrayContaining(["id=a9", "status=ready"]));
    const byFee = fakeAdmin({ data: [], error: null });
    await expireStalePreparedCharges(byFee.admin as never, { studioId: "s1", appointmentId: "ap1", chargeReason: "no_show_fee" }, NOW);
    expect(byFee.calls).toEqual(expect.arrayContaining(["appointment_id=ap1", "charge_reason=no_show_fee", "status=ready"]));
  });

  it("reports a failed write instead of pretending the expiry was recorded", async () => {
    const f = fakeAdmin({ data: null, error: { code: "57014" } });
    expect(await expireStalePreparedCharges(f.admin as never, { studioId: "s1", sessionId: "sess1" }, NOW)).toEqual({ ok: false });
  });
});
