import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ alerts: [] as Array<Record<string, unknown>>, persist: true }));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlertDurably: async (a: Record<string, unknown>) => {
    h.alerts.push(a);
    return h.persist;
  },
}));
const M = await import("@/lib/billing/stuck-refund-sweep");
const { sweepStuckPaymentRefunds, STUCK_REFUND_AFTER_MINUTES, STUCK_REFUND_EVENT, STUCK_REFUND_READ_FAILED_EVENT, STUCK_REFUND_REASON_NOT_SENT, STUCK_REFUND_REASON_UNSETTLED, STUCK_REFUND_READ_LIMIT } = M;

type Refund = { id: string; studio_id: string; appointment_id: string | null; attempt_id: string; amount_cents: number; currency: string; stripe_refund_id: string | null; legacy: boolean; requested_at: string };
type Call = { kind: "rpc" | "from"; name: string; args?: Record<string, unknown>; filters: Array<[string, unknown]>; op: string };

function fakeAdmin(opts: { refunds: Refund[] | null; readError?: boolean; existing?: Array<{ id: string; reason: string }>; dedupeError?: boolean }) {
  const calls: Call[] = [];
  return {
    calls,
    admin: {
      rpc(name: string, args: Record<string, unknown>) {
        calls.push({ kind: "rpc", name, args, filters: [], op: "rpc" });
        if (opts.readError || opts.refunds === null) return Promise.resolve({ data: null, error: { code: "42501" } });
        const before = String(args.p_requested_before);
        const rows = opts.refunds.filter((r) => r.requested_at < before).slice(0, Number(args.p_limit));
        return Promise.resolve({ data: rows, error: null });
      },
      from(table: string) {
        const filters: Array<[string, unknown]> = [];
        const call: Call = { kind: "from", name: table, filters, op: "select" };
        calls.push(call);
        const q: Record<string, unknown> = {};
        q.select = () => q;
        q.limit = () => q;
        q.eq = (c: string, v: unknown) => { filters.push([c, v]); return q; };
        q.then = (resolve: (v: unknown) => unknown) => {
          if (opts.dedupeError) return resolve({ data: null, error: { code: "57014" } });
          const id = filters.find(([c]) => c === "safe_details->>payment_refund_id")?.[1];
          const reason = filters.find(([c]) => c === "safe_details->>stuck_reason")?.[1];
          const ev = filters.find(([c]) => c === "event")?.[1];
          const hit = ev === STUCK_REFUND_EVENT ? (opts.existing ?? []).filter((a) => a.id === id && a.reason === reason) : [];
          return resolve({ data: hit.map(() => ({ id: "alert" })), error: null });
        };
        for (const m of ["insert", "update", "upsert", "delete"]) q[m] = () => { call.op = m; throw new Error(`WRITE ${m} on ${table}`); };
        return q;
      },
    },
  };
}

const R1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const R2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-10T12:00:00.000Z");
const refund = (id: string, stripeRefundId: string | null, requestedAt = "2026-12-10T10:00:00.000Z"): Refund => ({
  id, studio_id: STUDIO, appointment_id: "33333333-3333-4333-8333-333333333333", attempt_id: ATTEMPT, amount_cents: 4000, currency: "cad", stripe_refund_id: stripeRefundId, legacy: false, requested_at: requestedAt,
});
beforeEach(() => { h.alerts = []; h.persist = true; });

describe("stuck partial refund sweep: a card refund left pending_stripe is never silent", () => {
  it("a refund written pending before its Stripe call, then abandoned, raises ONE critical alert naming the refund and the safe next step", async () => {
    const f = fakeAdmin({ refunds: [refund(R1, null)] });
    const s = await sweepStuckPaymentRefunds({ admin: f.admin, now: NOW });
    expect(s).toMatchObject({ scanned: 1, stuck: 1, alerted: 1, already_alerted: 0, alert_failed: 0, read_failed: false, truncated: false });
    expect(h.alerts).toHaveLength(1);
    const a = h.alerts[0];
    expect(a).toMatchObject({ severity: "critical", event: STUCK_REFUND_EVENT, studioId: STUDIO });
    expect(a.safeDetails).toMatchObject({ payment_refund_id: R1, attempt_id: ATTEMPT, stuck_reason: STUCK_REFUND_REASON_NOT_SENT });
    expect(String(a.message)).toMatch(/Nothing was changed/);
    expect(String(a.message)).toMatch(/Check refund status/);
  });
  it("a refund Stripe accepted but that never settled is alerted under its own reason, with the Stripe refund id", async () => {
    const s = await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: [refund(R1, "re_123")] }).admin, now: NOW });
    expect(s.alerted).toBe(1);
    expect(h.alerts[0].safeDetails).toMatchObject({ stuck_reason: STUCK_REFUND_REASON_UNSETTLED, stripe_refund_id: "re_123" });
  });
  it("a legacy whole-payment refund left pending is alerted too, marked legacy, without the split-refund owner step", async () => {
    await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: [{ ...refund(R1, null), legacy: true }] }).admin, now: NOW });
    expect(h.alerts[0].safeDetails).toMatchObject({ payment_refund_id: R1, legacy: true, stuck_reason: STUCK_REFUND_REASON_NOT_SENT });
    expect(String(h.alerts[0].message)).toMatch(/^A whole-payment card refund/);
    expect(String(h.alerts[0].message)).not.toMatch(/Check refund status/);
  });
  it("asks the narrow read for rows requested before now minus the threshold, one row past the batch so truncation is visible", async () => {
    const f = fakeAdmin({ refunds: [] });
    await sweepStuckPaymentRefunds({ admin: f.admin, now: NOW });
    expect(f.calls[0]).toMatchObject({ kind: "rpc", name: "list_stuck_payment_refunds" });
    expect(f.calls[0].args).toEqual({ p_requested_before: new Date(NOW.getTime() - STUCK_REFUND_AFTER_MINUTES * 60_000).toISOString(), p_limit: STUCK_REFUND_READ_LIMIT + 1 });
  });
  it("NEGATIVE: a refund younger than the threshold (an owner still on the page) is not alerted", async () => {
    const s = await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: [refund(R1, null, "2026-12-10T11:59:00.000Z")] }).admin, now: NOW });
    expect(s).toMatchObject({ scanned: 0, alerted: 0 });
    expect(h.alerts).toEqual([]);
  });
  it("the dedupe key survives the real alert redactor", async () => {
    const { redactOpsAlertDetails } = await import("@/lib/ops/redact");
    await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: [refund(R1, null), refund(R2, "re_9")] }).admin, now: NOW });
    for (const a of h.alerts) {
      const stored = redactOpsAlertDetails(a.safeDetails as Record<string, unknown>);
      expect(stored.payment_refund_id).toBe((a.safeDetails as Record<string, unknown>).payment_refund_id);
      expect(stored.stuck_reason).toBe((a.safeDetails as Record<string, unknown>).stuck_reason);
    }
  });
});

describe("stuck partial refund sweep: once per refund and reason", () => {
  it("a refund already alerted for the same reason is not alerted again; a new reason for it is", async () => {
    const f = fakeAdmin({ refunds: [refund(R1, null), refund(R2, "re_1")], existing: [{ id: R1, reason: STUCK_REFUND_REASON_NOT_SENT }, { id: R2, reason: STUCK_REFUND_REASON_NOT_SENT }] });
    const s = await sweepStuckPaymentRefunds({ admin: f.admin, now: NOW });
    expect(s).toMatchObject({ stuck: 2, alerted: 1, already_alerted: 1 });
    expect((h.alerts[0].safeDetails as Record<string, unknown>).payment_refund_id).toBe(R2);
  });
  it("an unreadable dedupe check stays silent for that refund and is counted as a failure", async () => {
    const s = await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: [refund(R1, null)], dedupeError: true }).admin, now: NOW });
    expect(h.alerts).toEqual([]);
    expect(s.alert_failed).toBe(1);
  });
  it("an alert that could not be persisted is counted, so the next run tries again", async () => {
    h.persist = false;
    const s = await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: [refund(R1, null)] }).admin, now: NOW });
    expect(s).toMatchObject({ alerted: 0, alert_failed: 1 });
  });
  it("an unreadable refund read reports read_failed and raises ONE critical alert about the sweep itself", async () => {
    const s = await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: null }).admin, now: NOW });
    expect(s.read_failed).toBe(true);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ severity: "critical", event: STUCK_REFUND_READ_FAILED_EVENT });
  });
  it("more stuck rows than one batch is reported as truncated, and the batch is still alerted", async () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const many = Array.from({ length: STUCK_REFUND_READ_LIMIT + 1 }, (_, i) => refund(id(i + 1), null));
    const s = await sweepStuckPaymentRefunds({ admin: fakeAdmin({ refunds: many }).admin, now: NOW });
    expect(s).toMatchObject({ truncated: true, scanned: STUCK_REFUND_READ_LIMIT, alerted: STUCK_REFUND_READ_LIMIT });
  });
});

describe("stuck partial refund sweep: alerts, never moves money", () => {
  it("the fake saw one read, ops_alerts selects and nothing else", async () => {
    const f = fakeAdmin({ refunds: [refund(R1, null), refund(R2, "re_2")] });
    await sweepStuckPaymentRefunds({ admin: f.admin, now: NOW });
    expect(f.calls.map((c) => `${c.kind}:${c.name}:${c.op}`)).toEqual(["rpc:list_stuck_payment_refunds:rpc", "from:ops_alerts:select", "from:ops_alerts:select"]);
  });
  it("source: no write verb, no Stripe, no refund runner, and the only rpc is the read", () => {
    const src = readFileSync(join(process.cwd(), "lib/billing/stuck-refund-sweep.ts"), "utf8");
    expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    expect(src).not.toMatch(/@\/lib\/stripe|payment-partial-refund|refundCardPayment|getSessionPaymentStripe|refunds\.(create|retrieve|list)/);
    expect([...src.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1])).toEqual(["list_stuck_payment_refunds"]);
    expect(src).toMatch(/recordOpsAlertDurably/);
  });
});
