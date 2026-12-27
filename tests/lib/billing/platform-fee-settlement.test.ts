import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

// Stripe's side is simulated with its real rules: the fee object and the fee part of a refund appear late, an idempotency key repeats its first answer and
// refuses other parameters, and more than the fee can never be returned. Order: docs.stripe.com/connect/direct-charges.
vi.mock("server-only", () => ({}));
type FeeRefund = { id: string; amount: number; created: number; metadata: Record<string, string>; visible: boolean };
type Refund = { id: string; amount: number; created: number; status: string; metadata: Record<string, string>; failure_balance_transaction?: unknown };
const s = vi.hoisted(() => ({
  now: 0, fee: 50, feeVisible: true, stripeFee: 50 as number | null, refunds: [] as Refund[], feeRefunds: [] as FeeRefund[], keys: {} as Record<string, { amount: number; id: string }>, creates: 0,
  slowReads: false, honeIds: [] as string[], row: {} as Record<string, unknown>, record: null as null | { fee: number; returns: Array<{ id: string; amount: number; dispute?: string }> }, recordAnswer: "ok",
  currency: "usd", disputes: [] as Array<Record<string, unknown>>, disputeReads: 0, alerts: [] as Array<{ event: string; severity: string }>, alertKeys: [] as string[], alertKept: true, dbError: null as null | { code: string }, sweep: [] as Array<Record<string, unknown>>, live: false,
  hand: [] as Array<{ id: string; source: string; amount: number; type: string; reporting_category: string }>, open: [] as string[], asked: [] as unknown[],
  listFails: false, accounts: [] as Array<{ studio_id: string; stripe_account_id: string; payment_id: string }>, badCharge: "", recordFails: false, reads: 0, hangs: false, order: [] as unknown[], updates: [] as Array<Record<string, unknown>>,
}));
const stripe = vi.hoisted(() => ({
  charges: { retrieve: async (id: string) => { if (id === s.badCharge) throw new Error("api_error"); return { disputed: s.disputes.length > 0, application_fee_amount: s.stripeFee, application_fee: s.feeVisible && s.stripeFee !== null ? { id: "fee_1", amount: s.stripeFee, currency: s.currency } : null }; } },
  disputes: { list: async (p: { charge?: string; starting_after?: string }) => {
    if (p.charge) s.disputeReads++;
    if (s.listFails && !p.charge) throw new Error("api_error");
    const all = s.disputes.map((d) => ({ charge: "ch_1", ...d })).filter((d) => !p.charge || d.charge === p.charge);
    const from = p.starting_after ? all.findIndex((d) => (d as { id?: string }).id === p.starting_after) + 1 : 0;
    return { data: all.slice(from, from + 100), has_more: all.length > from + 100 };
  } },
  refunds: { list: async () => ({ data: [...s.refunds].reverse(), has_more: false }) },
  balanceTransactions: { list: async (p: { source: string }) => ({ data: s.hand.filter((t) => t.source === p.source).map((t) => ({ created: 900, currency: s.currency, ...t })), has_more: false }) },
  applicationFees: {
    retrieve: async () => ({ id: "fee_1", amount: s.stripeFee, currency: s.currency }),
    listRefunds: async () => {
      const seen = s.feeRefunds.filter((f) => f.visible).map((f) => ({ ...f }));
      if (s.slowReads) await new Promise((r) => setTimeout(r, 5));
      return { data: seen, has_more: false };
    },
    createRefund: async (_fee: string, p: { amount: number; metadata: Record<string, string> }, o: { idempotencyKey: string }) => {
      const before = s.keys[o.idempotencyKey];
      if (before) {
        if (before.amount !== p.amount) throw new Error("idempotency_error");
        return s.feeRefunds.find((f) => f.id === before.id);
      }
      if (s.feeRefunds.reduce((n, f) => n + f.amount, 0) + p.amount > s.fee) throw new Error("more than the fee");
      s.creates++;
      const made = { id: `fr_${s.feeRefunds.length + 1}`, amount: p.amount, created: ++s.now, metadata: p.metadata, visible: true };
      s.feeRefunds.push(made); s.keys[o.idempotencyKey] = { amount: p.amount, id: made.id };
      return made;
    },
  },
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => s.live }));
vi.mock("@/lib/stripe/webhook-platform", () => ({ webhookStripe: () => stripe }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: async () => stripe }));
vi.mock("@/lib/ops/alerts", () => {
  const keep = async (a: { event: string; severity: string; dedupeKey?: string }) => {
    const seen = a.dedupeKey && s.alertKeys.includes(a.event + a.dedupeKey);
    if (a.dedupeKey) s.alertKeys.push(a.event + a.dedupeKey);
    if (seen) return true;
    s.alerts.push({ event: a.event, severity: a.severity }); return s.alertKept; };
  return { recordOpsAlert: keep, recordOpsAlertDurably: keep };
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      if (table !== "payment_charge_attempts") throw new Error(`no direct read of ${table}: service_role may not (0393)`);
      let rows: unknown = s.sweep;
      for (const m of ["select", "not", "limit"]) q[m] = () => q;
      for (const m of ["eq", "lt"]) q[m] = (column: string, v: unknown) => { s.asked.push([m, column, v]); return q; };
      q.is = (column: string) => { if (Array.isArray(rows)) rows = rows.filter((r) => !(r as Record<string, unknown>)[column]); return q; };
      q.in = (column: string, wanted: unknown[]) => { rows = s.sweep.filter((r) => wanted.includes(r[column])); return q; };
      q.order = (column: string, how: unknown) => { s.order.push([column, how]); return q; };
      q.update = (p: Record<string, unknown>) => { rows = null; s.updates.push(p); return q; };
      q.maybeSingle = async () => { s.reads++; return s.hangs ? new Promise(() => undefined) : { data: s.dbError ? null : s.row, error: s.dbError }; };
      q.single = async () => ({ data: s.dbError ? null : { stripe_livemode: s.live }, error: s.dbError });
      q.then = (done: (v: unknown) => unknown) => done({ data: rows, error: s.dbError });
      return q;
    },
    rpc: async (name: string, p: { p_fee_cents: number; p_returns: Array<{ id: string; amount: number }> }) => {
      if (name === "platform_fee_hone_refund_ids") return { data: s.dbError ? null : [...s.honeIds], error: s.dbError };
      if (name === "platform_fee_taken_back_open") return { data: s.open, error: null };
      if (name === "platform_fee_accounts") return { data: s.dbError ? null : s.accounts, error: s.dbError };
      if (name !== "record_platform_fee_state") throw new Error(name);
      if (s.recordFails) return { data: null, error: { code: "57014" } };
      if (s.recordAnswer === "ok") s.record = { fee: p.p_fee_cents, returns: p.p_returns };
      return { data: s.recordAnswer, error: null };
    },
  }),
}));
const { settlePlatformFee, settlePlatformFeeForEvent, settlePlatformFeeAfterRefund, checkPlatformFees, checkLostDisputes, PlatformFeeWaitingError } = await import("@/lib/billing/platform-fee-settlement");

const PAID = 10000;
const payment = { id: "att-1", studio_id: "st-1", client_id: "c-1", amount_cents: PAID, currency: "usd", stripe_charge_id: "ch_1", stripe_account_id: "acct_1", stripe_livemode: false, platform_fee_cents: 50 as number | null, charged_at: "2026-12-20T00:00:00Z" };
afterEach(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
  Object.assign(s, { hand: [], open: [], asked: [], badCharge: "", recordFails: false, listFails: false, accounts: [], currency: "usd", disputes: [], disputeReads: 0, now: 100, fee: 50, feeVisible: true, stripeFee: 50, refunds: [], feeRefunds: [], keys: {}, creates: 0, slowReads: false, honeIds: [], row: { ...payment }, record: null, recordAnswer: "ok", alerts: [], alertKeys: [], alertKept: true, dbError: null, sweep: [], live: false, reads: 0, hangs: false, order: [], updates: [] });
});
/** Hone's own refund: Stripe returns the proportional part itself, and may show it later. */
const byHone = (amount: number, shown = true, metadata: Record<string, string> = { hone_payment_refund_id: "x" }) => {
  const id = `re_${++s.now}`;
  s.refunds.push({ id, amount, created: s.now, status: "succeeded", metadata });
  const complete = s.refunds.reduce((n, r) => n + r.amount, 0) >= PAID;
  const part = complete ? s.fee - s.feeRefunds.reduce((n, f) => n + f.amount, 0) : Math.floor((s.fee * amount) / PAID);
  if (part > 0) s.feeRefunds.push({ id: `fr_${s.feeRefunds.length + 1}`, amount: part, created: s.now, metadata: {}, visible: shown });
  return id;
};
const show = () => s.feeRefunds.forEach((f) => { f.visible = true; });
const inDashboard = (amount: number, status = "succeeded") => { const id = `re_${++s.now}`; s.refunds.push({ id, amount, created: s.now, status, metadata: {} }); return id; };
const returned = () => s.feeRefunds.reduce((n, f) => n + f.amount, 0);
const settle = () => settlePlatformFee(stripe as unknown as Stripe, { ...payment, currency: s.currency });
/** As both Stripe sandboxes answered: the fee refund stays listed, and the studio's entry for the failed refund names what Stripe took back. */
const fails = (id: string, takenBack: number, currency = s.currency) => {
  const r = s.refunds.find((x) => x.id === id) as Refund;
  Object.assign(r, { status: "failed", failure_balance_transaction: { id: `txn_${id}`, created: ++s.now, fee_details: takenBack > 0 ? [{ type: "application_fee", amount: takenBack, currency }] : [] } });
  return r;
};
const dispute = (amount: number, status: string) => { const d = { id: `dp_${++s.now}`, amount, created: s.now, status, currency: s.currency }; s.disputes.push(d); return d; };
const event = (over: Record<string, unknown> = {}) => ({ id: "evt_1", type: "charge.refunded", data: { object: { object: "charge", id: "ch_1", currency: "usd", ...over } } }) as unknown as Stripe.Event;
const ctx = { studioId: "st-1", stripeAccountId: "acct_1", livemode: false };
/** The payment row that the event's own handler had already read. */
const loaded = () => s.row as never;
const disputeEvent = (type = "charge.dispute.closed", status = "lost") => ({ id: "evt_2", type, data: { object: { object: "dispute", id: "dp_1", charge: "ch_1", currency: s.currency, status } } }) as unknown as Stripe.Event;

describe("a refund in the studio's own Stripe Dashboard: Stripe keeps the fee, Hone returns the part once", () => {
  it("full and partial, with every replay", async () => {
    inDashboard(4000);
    for (let i = 0; i < 3; i++) expect(await settle()).toBe("settled");
    expect([returned(), s.creates]).toEqual([20, 1]);
    inDashboard(6000);
    for (let i = 0; i < 3; i++) expect(await settle()).toBe("settled");
    expect([returned(), s.creates]).toEqual([50, 2]);
    expect(s.record?.returns.map((r) => r.amount)).toEqual([20, 30]);
    expect(s.alerts).toEqual([]);
  });
  it("two settlements at once return the part once", async () => {
    s.slowReads = true;
    inDashboard(5000);
    expect(await Promise.all([settle(), settle()])).toEqual(["settled", "settled"]);
    expect([returned(), s.creates]).toEqual([25, 1]);
  });
  it("an answer lost after Stripe returned the part: the repeat finds it and returns nothing more", async () => {
    inDashboard(5000);
    s.recordAnswer = "returns_conflict";
    expect(await settle()).toBe("review");
    expect(s.updates).toEqual([{ platform_fee_checked_at: null }]);
    s.recordAnswer = "ok";
    expect(await settle()).toBe("settled");
    expect([returned(), s.creates]).toEqual([25, 1]);
  });
  it("a pending or failed Dashboard refund returns nothing", async () => {
    inDashboard(5000, "pending"); inDashboard(1000, "failed");
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(0);
  });
});

describe("a refund made by Hone: Stripe returns the part itself, possibly late", () => {
  it("Hone partial refund, webhook before its part is visible, then a Dashboard refund, then replays", async () => {
    byHone(4000, false);
    await expect(settlePlatformFeeForEvent(event(), ctx, loaded())).rejects.toBeInstanceOf(PlatformFeeWaitingError);
    expect([returned(), s.creates]).toEqual([20, 0]);
    inDashboard(3000);
    await expect(settlePlatformFeeForEvent(event(), ctx, loaded())).rejects.toBeInstanceOf(PlatformFeeWaitingError);
    expect(s.creates).toBe(0);
    show();
    for (let i = 0; i < 3; i++) expect(await settlePlatformFeeForEvent(event(), ctx, loaded())).toBe("settled");
    expect([returned(), s.creates]).toEqual([35, 1]);
    inDashboard(3000);
    s.slowReads = true;
    await Promise.all([settle(), settle()]);
    await settle();
    expect([returned(), s.creates]).toEqual([50, 2]);
    expect(s.alerts).toEqual([]);
  });
  it("Dashboard first, then Hone while the first part is still missing: each refund gets its own part only", async () => {
    inDashboard(5000);
    byHone(2500, false);
    expect(await settle()).toBe("waiting");
    show();
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(37);
    expect(s.creates).toBe(1);
  });
  it("a refund known only from Hone's own record, without metadata, still counts as Hone's", async () => {
    s.honeIds = [byHone(4000, false, {})];
    expect(await settle()).toBe("waiting");
    expect(s.creates).toBe(0);
  });
  it("never more than the proportional share, whatever the order and whenever Stripe shows its part", async () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    for (let round = 0; round < 300; round++) {
      Object.assign(s, { now: 100, refunds: [], feeRefunds: [], keys: {}, creates: 0, record: null, alerts: [] });
      s.fee = s.stripeFee = 50;
      let left = PAID;
      while (left > 0) {
        const amount = rnd(4) === 0 ? left : Math.min(left, 1 + rnd(4000));
        left -= amount;
        if (rnd(2)) byHone(amount, rnd(2) === 0); else inDashboard(amount);
        if (rnd(2)) await Promise.all([settle().catch(() => null), settle().catch(() => null)]);
        const refunded = PAID - left;
        expect(returned()).toBeLessThanOrEqual(refunded >= PAID ? 50 : Math.floor((2 * 50 * refunded + PAID) / (2 * PAID)));
      }
      show();
      expect(await settle()).toBe("settled");
      expect(returned()).toBe(50);
    }
  });
});

describe("a refund made through the Stripe API by somebody else counts like a Dashboard refund", () => {
  it("its own metadata does not make it Hone's", async () => {
    s.refunds.push({ id: "re_api", amount: 5000, created: ++s.now, status: "succeeded", metadata: { order: "77", source: "other-app" } });
    expect(await settle()).toBe("settled");
    expect([returned(), s.creates]).toEqual([25, 1]);
  });
});

describe("a lost dispute returns its share of the fee, by one rule for every payment that carries one", () => {
  it("a payment without a dispute asks Stripe for none", async () => {
    inDashboard(4000);
    expect(await settle()).toBe("settled");
    expect(s.disputeReads).toBe(0);
  });
  it.each([["part of the payment", [2500], 13], ["two disputes, both lost", [5000, 5000], 50], ["two disputes that leave a rest", [3000, 3000], 30], ["more than was paid", [PAID + 900], 50]])("%s", async (_name, amounts, fee) => {
    const lost = amounts.map((amount) => dispute(amount, "lost").id);
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect(returned()).toBe(fee);
    expect(s.record?.returns.map((r) => r.dispute)).toEqual(lost);
    expect(s.alerts).toEqual([]);
  });
  it("one of two disputes lost: only its share", async () => {
    dispute(5000, "won"); dispute(5000, "lost");
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(25);
  });
  it("a refund after a lost part returns only its own share, and the record keeps the two apart", async () => {
    const d = dispute(4000, "lost");
    await settle();
    inDashboard(6000);
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect(s.record?.returns.map((r) => [r.amount, r.dispute])).toEqual([[20, d.id], [30, undefined]]);
  });
  it("a refund by Hone after the whole fee is back: Stripe returns no part, and none is waited for", async () => {
    dispute(PAID, "lost");
    await settle();
    s.refunds.push({ id: "re_late", amount: 1000, created: ++s.now, status: "succeeded", metadata: { hone_payment_refund_id: "x" } });
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(50);
  });
  it("a lost dispute that is won later after all: the studio keeps what was returned, Hone is told, and nothing is taken back", async () => {
    const d = dispute(PAID, "lost");
    await settle();
    d.status = "won";
    expect(await settle()).toBe("review");
    expect([returned(), s.creates]).toEqual([50, 1]);
    expect(s.alerts).toEqual([{ event: "platform_fee_dispute_no_longer_lost", severity: "critical" }]);
  });
  it("a new dispute event returns nothing unless Stripe opened it as lost", async () => {
    dispute(PAID, "needs_response");
    expect(await settlePlatformFeeForEvent(disputeEvent("charge.dispute.created", "needs_response"), ctx, null)).toBe("no_fee");
    expect(s.reads).toBe(0);
    s.disputes[0].status = "lost";
    expect(await settlePlatformFeeForEvent(disputeEvent("charge.dispute.created", "lost"), ctx, null)).toBe("settled");
    expect(returned()).toBe(50);
  });
  it.each(["won", "needs_response", "under_review", "warning_closed"])("%s: the fee stays", async (status) => {
    dispute(PAID, status);
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(0);
  });
  it("lost: the whole fee goes back once, with every duplicate and two runs at once", async () => {
    s.slowReads = true;
    const d = dispute(PAID, "lost");
    expect(await Promise.all([settle(), settle()])).toEqual(["settled", "settled"]);
    for (let i = 0; i < 3; i++) expect(await settle()).toBe("settled");
    expect([returned(), s.creates]).toEqual([50, 1]);
    expect(Object.keys(s.keys)).toEqual([`hone:platform_fee_return:dispute:${d.id}`]);
    expect(s.feeRefunds[0].metadata.hone_stripe_dispute_id).toBe(d.id);
  });
  it.each(["Hone", "the Dashboard"])("a partial refund by %s before the dispute, then the rest is lost: together the whole fee, never more", async (who) => {
    if (who === "Hone") byHone(4000); else inDashboard(4000);
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(20);
    const d = dispute(6000, "needs_response");
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(20);
    d.status = "lost";
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect(returned()).toBe(50);
  });
  it("wrong order: the lost dispute is seen before Stripe shows the fee part of an earlier refund", async () => {
    byHone(4000, false);
    dispute(6000, "lost");
    expect(await settle()).toBe("waiting");
    expect(s.creates).toBe(0);
    show();
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(50);
  });
  it("a dispute and a refund of the same money never return more than the fee", async () => {
    inDashboard(PAID); dispute(PAID, "lost");
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect(returned()).toBe(50);
  });
  it("another currency than the payment: nothing is returned and the operator is told", async () => {
    dispute(PAID, "lost").currency = "eur";
    expect([await settle(), await settle()]).toEqual(["review", "review"]);
    expect(s.alerts).toHaveLength(1);
    expect([returned(), s.alerts[0].event]).toEqual([0, "platform_fee_dispute_currency"]);
  });
});

describe("a refund by Hone that fails later: Stripe takes its fee part back", () => {
  const recorded = () => s.record?.returns.map((r) => r.amount);
  it("the part is no longer counted as returned, and that is no difference", async () => {
    const id = byHone(5000);
    expect(await settle()).toBe("settled");
    fails(id, 25);
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect(s.record?.returns).toEqual([{ id: "fr_1", amount: 25, created: expect.any(Number) }, { id: `txn_${id}`, amount: -25, created: expect.any(Number), failed_refund: id }]);
    expect([s.creates, s.alerts]).toEqual([0, []]);
  });
  it("half is lost afterwards: the studio gets its 25 cents, not nothing", async () => {
    fails(byHone(5000), 25);
    dispute(5000, "lost");
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect([s.creates, recorded(), s.alerts]).toEqual([1, [25, 25, -25], []]);
  });
  it.each([["half", 5000, 25, 1, [25, 25, -25], 25], ["the whole payment", PAID, 50, 0, [50, -50], 0]] as const)("%s failed, then all is lost: Hone returns what Stripe allows, records what the studio has and reports the rest once", async (_n, amount, part, creates, amounts, has) => {
    fails(byHone(amount), part);
    dispute(PAID, "lost");
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("review");
    expect([s.creates, recorded()]).toEqual([creates, amounts]);
    expect(recorded()?.reduce((n, a) => n + a, 0)).toBe(has);
    expect(s.alerts).toEqual([{ event: "platform_fee_return_differs", severity: "critical" }]);
  });
  it.each(["no entry", "another currency"])("%s: unknown, so nothing is sent or recorded, the payment stays unchecked and the operator is told once", async (how) => {
    const r = fails(byHone(5000), 25, how === "no entry" ? "usd" : "cad");
    if (how === "no entry") r.failure_balance_transaction = null;
    dispute(5000, "lost");
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("review");
    expect([s.creates, s.record]).toEqual([0, null]);
    expect(s.updates[0]).toEqual({ platform_fee_checked_at: null });
    expect(s.alerts).toEqual([{ event: "platform_fee_taken_back_unknown", severity: "critical" }]);
  });
  it.each([[-25, 1], [0, 0]] as const)("unknown, then the operator noted %i: that entry is used, the lost dispute gets its share and nothing is counted twice", async (noted, creates) => {
    const id = byHone(5000);
    fails(id, 25).failure_balance_transaction = null;
    dispute(5000, "lost");
    expect(await settle()).toBe("review");
    s.row = { ...payment, platform_fee_returns: [{ id: "fr_1", amount: 25, created: 1 }, { id: `operator:${id}`, amount: noted, created: 2, failed_refund: id }] };
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    fails(id, 25);
    expect(await settle()).toBe("settled");
    expect(s.record?.returns.filter((r) => "failed_refund" in r)).toEqual([{ id: `operator:${id}`, amount: noted, created: 2, failed_refund: id }]);
    expect([s.record?.returns.reduce((n, r) => n + r.amount, 0), s.creates]).toEqual([25, creates]);
  });
  const noted0 = (id: string) => { s.row = { ...payment, platform_fee_returns: [{ id: `operator:${id}`, amount: 0, created: 2, failed_refund: id }] }; };
  it("closed with 0, another refund by Hone stands: a later lost dispute gets its share and does not wait forever", async () => {
    const id = byHone(5000);
    s.feeRefunds = [];
    fails(id, 25).failure_balance_transaction = null;
    byHone(3000);
    noted0(id);
    expect(await settle()).toBe("settled");
    dispute(2000, "lost");
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect([returned(), s.creates, s.alerts]).toEqual([25, 1, []]);
  });
  it("closed with 0 while the studio kept that part: a newer refund's own part is still waited for", async () => {
    const id = byHone(5000);
    fails(id, 25).failure_balance_transaction = null;
    noted0(id);
    s.now += 100;
    byHone(3000, false);
    dispute(2000, "lost");
    expect([await settle(), s.creates]).toEqual(["waiting", 0]);
    show();
    expect(await settle()).not.toBe("waiting");
  });
  const byHand = (source: string, amount: number, over = {}) => s.hand.push({ id: `txn_hand_${s.hand.length + 1}`, source, amount, type: "adjustment", reporting_category: "fee", ...over });
  it("the fee taken again is returned by hand: Hone records Stripe's entry, and the payment is right again", async () => {
    const id = byHone(PAID);
    fails(id, 50);
    dispute(PAID, "lost");
    expect(await settle()).toBe("review");
    byHand(id, 5_000, { type: "refund_failure", reporting_category: "refund_failure" });
    byHand(id, 50);
    s.alerts = [];
    for (let i = 0; i < 2; i++) expect(await settle()).toBe("settled");
    expect(s.record?.returns.at(-1)).toEqual({ id: "txn_hand_2", amount: 50, created: 900, returned_for: id });
    expect([recorded(), s.creates, s.alerts]).toEqual([[50, -50, 50], 0, []]);
  });
  it("a part returned by hand is not returned a second time by Hone", async () => {
    const id = byHone(5000);
    fails(id, 25);
    byHand(id, 25);
    dispute(5000, "lost");
    expect(await settle()).toBe("settled");
    expect([recorded(), s.creates]).toEqual([[25, -25, 25], 0]);
  });
  it("the daily check asks again about a fee taken again, because no event tells of a return by hand", async () => {
    const id = byHone(PAID);
    fails(id, 50);
    dispute(PAID, "lost");
    byHand(id, 50);
    s.sweep = [{ ...payment, platform_fee_checked_at: "2026-12-22T11:00:00Z" }];
    expect(await checkPlatformFees()).toMatchObject({ checked: 0 });
    s.open = [payment.id];
    expect(await checkPlatformFees()).toMatchObject({ checked: 1, settled: 1 });
    expect(recorded()).toEqual([50, -50, 50]);
  });
  it("made in the Dashboard: Stripe took nothing back, the studio keeps the part, and a later lost dispute adds only what is missing", async () => {
    const id = inDashboard(5000);
    await settle();
    fails(id, 0);
    expect(await settle()).toBe("review");
    dispute(PAID, "lost");
    expect(await settle()).toBe("settled");
    expect(returned()).toBe(50);
  });
  it("99.50 of 100.00 in small parts, each rounded by Stripe on its own, raises no alert", async () => {
    for (const [amount, part] of [[50, 0], [50, 0], [9850, 49]]) {
      s.refunds.push({ id: `re_${++s.now}`, amount, created: s.now, status: "succeeded", metadata: { hone_payment_refund_id: "x" } });
      if (part > 0) s.feeRefunds.push({ id: `fr_${s.now}`, amount: part, created: s.now, metadata: {}, visible: true });
    }
    expect(await settle()).toBe("settled");
    expect(s.alerts).toEqual([]);
  });
  it("the part of a newer refund by Hone is still waited for", async () => {
    fails(byHone(5000), 25);
    byHone(3000, false);
    dispute(2000, "lost");
    expect(await settle()).toBe("waiting");
    expect(s.creates).toBe(0);
  });
});

describe("the daily check finds a lost dispute whose event never came", () => {
  beforeEach(() => { s.accounts = [{ studio_id: "st-1", stripe_account_id: "acct_1", payment_id: "att-1" }]; });
  it("one payment that fails does not keep the next one out, and is still reported", async () => {
    dispute(PAID, "lost");
    Object.assign(dispute(PAID, "lost"), { charge: "ch_bad" });
    s.sweep = [{ ...row(), id: "att-bad", stripe_charge_id: "ch_bad" }, row()];
    s.badCharge = "ch_bad";
    expect(await checkLostDisputes()).toMatchObject({ checked: 2, settled: 1, failed: 1 });
    expect(returned()).toBe(50);
  });
  it("marks the payment unchecked before a part is sent, so a failed save never leaves an old figure looking known", async () => {
    dispute(PAID, "lost");
    s.sweep = [row()];
    s.recordFails = true;
    expect(await checkLostDisputes()).toMatchObject({ checked: 1, failed: 1 });
    expect(s.creates).toBe(1);
    expect(s.updates).toContainEqual({ platform_fee_checked_at: null });
  });
  it("notes each account's turn before asking Stripe, so a run that is cut off goes on with the next one", async () => {
    s.listFails = true;
    const now = new Date("2026-12-23T11:00:00Z");
    await checkLostDisputes(now);
    expect(s.updates).toEqual([{ platform_fee_disputes_asked_at: now.toISOString() }]);
  });
  const row = (returns: Array<{ id: string; dispute?: string }> | null = null) => ({ ...payment, platform_fee_returns: returns });
  it("lost and nothing recorded: the share goes back; recorded: nothing is asked again", async () => {
    const d = dispute(PAID, "lost");
    s.sweep = [row()];
    expect(await checkLostDisputes()).toMatchObject({ checked: 1, settled: 1, failed: 0 });
    expect(returned()).toBe(50);
    s.sweep = [row([{ id: "fr_1", dispute: d.id }])];
    expect(await checkLostDisputes()).toMatchObject({ checked: 0, failed: 0 });
    d.status = "won";
    expect(await checkLostDisputes()).toMatchObject({ checked: 1, review: 1 });
  });
  it("an open or won dispute is left alone", async () => {
    dispute(PAID, "needs_response"); dispute(PAID, "won");
    s.sweep = [row()];
    expect(await checkLostDisputes()).toMatchObject({ checked: 0, failed: 0 });
    expect(returned()).toBe(0);
  });
  it("reads every page", async () => {
    for (let i = 0; i < 230; i++) Object.assign(dispute(100, "won"), { charge: `ch_x${i}` });
    dispute(PAID, "lost");
    s.sweep = [row()];
    expect(await checkLostDisputes()).toMatchObject({ checked: 1, settled: 1 });
  });
  it("no payment with the fee asks Stripe nothing; no migration is no failure; an unanswered read is one", async () => {
    s.accounts = []; s.listFails = true;
    expect(await checkLostDisputes()).toMatchObject({ checked: 0, failed: 0 });
    s.accounts = [{ studio_id: "st-1", stripe_account_id: "acct_1", payment_id: "att-1" }];
    expect(await checkLostDisputes()).toMatchObject({ failed: 1 });
    s.dbError = { code: "PGRST202" };
    expect(await checkLostDisputes()).toMatchObject({ failed: 0 });
    s.dbError = { code: "57014" };
    expect(await checkLostDisputes()).toMatchObject({ failed: 1 });
  });
});

describe("Canada: the same settlement once a payment carries the fee, and no new failure when it does not", () => {
  beforeEach(() => { s.currency = "cad"; s.row = { ...payment, currency: "cad" }; });
  const cadEvent = () => event({ currency: "cad" });
  it("a Dashboard refund of a fee-bearing CAD payment returns its part once", async () => {
    inDashboard(5000);
    for (let i = 0; i < 2; i++) expect(await settlePlatformFeeForEvent(cadEvent(), ctx, loaded())).toBe("settled");
    expect([returned(), s.creates]).toEqual([25, 1]);
  });
  it("no fee, or no migration: the event is handled as always, without one read of its own", async () => {
    s.hangs = true;
    s.row = { ...payment, currency: "cad", platform_fee_cents: null };
    expect(await settlePlatformFeeForEvent(cadEvent(), ctx, loaded())).toBe("no_fee");
    const { platform_fee_cents: _none, ...before0597 } = payment;
    expect(await settlePlatformFeeForEvent(cadEvent(), ctx, before0597)).toBe("no_fee");
    expect(await settlePlatformFeeForEvent(cadEvent(), ctx, null)).toBe("no_fee");
    expect([s.reads, s.creates, s.alerts, s.updates]).toEqual([0, 0, [], []]);
  });
});

describe("the reads of a settlement", () => {
  afterEach(() => vi.useRealTimers());
  it.each(["", "on"])("a refund event of a payment with the fee uses the row already loaded, also with the fee switch at %j", async (value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    inDashboard(5000);
    expect(await settlePlatformFeeForEvent(event(), ctx, loaded())).toBe("settled");
    expect([returned(), s.reads]).toEqual([25, 0]);
  });
  it("the event names another charge than the loaded row: the payment is read by its charge", async () => {
    inDashboard(5000);
    expect(await settlePlatformFeeForEvent(event(), ctx, { ...payment, stripe_charge_id: "ch_other" })).toBe("settled");
    expect(s.reads).toBe(1);
  });
  it("a dispute loads no payment before, so it reads once; no answer in time fails the event, and Stripe sends it again", async () => {
    dispute(PAID, "lost");
    expect(await settlePlatformFeeForEvent(disputeEvent(), ctx, null)).toBe("settled");
    expect([returned(), s.reads]).toEqual([50, 1]);
    s.hangs = true;
    vi.useFakeTimers();
    const late = expect(settlePlatformFeeForEvent(disputeEvent(), ctx, null)).rejects.toThrow("platform_fee_read_timeout");
    await vi.advanceTimersByTimeAsync(2000);
    await late;
  });
  it("a read that never answers after a refund by Hone: the refund ends in time and the operator is told", async () => {
    s.hangs = true;
    vi.useFakeTimers();
    const done = settlePlatformFeeAfterRefund({ id: "att-1", studioId: "st-1", clientId: "c-1" });
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(s.alerts).toEqual([{ event: "platform_fee_return_unchecked", severity: "warning" }]);
  });
});

describe("reconciliation with Stripe", () => {
  it("an unrefunded payment: the fee is compared and recorded", async () => {
    expect(await settle()).toBe("settled");
    expect(s.record).toEqual({ fee: 50, returns: [] });
  });
  it("a fee object that Stripe did not create yet is waited for", async () => {
    s.feeVisible = false;
    expect(await settle()).toBe("waiting");
    expect(s.alerts).toEqual([]);
  });
  it.each([["another amount", 49], ["no fee at all", null]])("%s at Stripe raises a critical alert, sends nothing and records nothing", async (_n, fee) => {
    s.stripeFee = fee; inDashboard(5000);
    expect(await settle()).toBe("review");
    expect([s.creates, s.record]).toEqual([0, null]);
    expect(s.alerts).toEqual([{ event: "platform_fee_differs", severity: "critical" }]);
  });
  it("more returned at Stripe than Hone expects raises a critical alert and keeps Stripe's figure", async () => {
    s.feeRefunds.push({ id: "fr_x", amount: 10, created: 1, metadata: {}, visible: true });
    expect(await settle()).toBe("review");
    expect(s.record?.returns).toEqual([{ id: "fr_x", amount: 10, created: 1 }]);
    expect(s.alerts[0].event).toBe("platform_fee_return_differs");
  });
  it("an alert that could not be saved fails the run, so it is repeated", async () => {
    s.stripeFee = 49; s.alertKept = false;
    await expect(settle()).rejects.toThrow("platform_fee_alert_unrecorded");
  });
  it("a payment without a fee and the other mode never reach Stripe", async () => {
    inDashboard(5000);
    expect(await settlePlatformFeeForEvent(event(), { ...ctx, livemode: true }, loaded())).toBe("no_fee");
    s.row = { ...payment, platform_fee_cents: null };
    expect(await settlePlatformFeeForEvent(event(), ctx, loaded())).toBe("no_fee");
    expect(await settlePlatformFee(stripe as unknown as Stripe, { ...payment, platform_fee_cents: null })).toBe("no_fee");
    expect(s.creates).toBe(0);
  });
  it("after a refund by Hone a failure here never turns the refund into an error", async () => {
    s.dbError = { code: "57014" };
    await settlePlatformFeeAfterRefund({ id: "att-1", studioId: "st-1", clientId: "c-1" });
    expect(s.alerts).toEqual([{ event: "platform_fee_return_unchecked", severity: "warning" }]);
  });
  it("the daily check: compares, and reports a fee that is missing a day after the payment", async () => {
    s.sweep = [payment];
    expect(await checkPlatformFees(new Date("2026-12-23T11:00:00Z"))).toMatchObject({ checked: 1, settled: 1, failed: 0 });
    s.feeVisible = false;
    expect(await checkPlatformFees(new Date("2026-12-20T02:00:00Z"))).toMatchObject({ waiting: 1 });
    expect(s.alerts).toEqual([]);
    expect(await checkPlatformFees(new Date("2026-12-23T11:00:00Z"))).toMatchObject({ waiting: 1 });
    expect(await checkPlatformFees(new Date("2026-12-23T12:00:00Z"), { studioId: "st-1", deadline: Date.now() + 5_000 })).toMatchObject({ waiting: 1 });
    expect(s.alerts).toEqual([{ event: "platform_fee_missing_at_stripe", severity: "critical" }]);
    await checkPlatformFees(new Date("2026-12-24T11:00:00Z"));
    expect(s.alerts).toHaveLength(2);
    s.dbError = { code: "57014" };
    expect(await checkPlatformFees()).toMatchObject({ failed: 1 });
  });
  it("gives each call to Stripe a time limit of its own", async () => {
    const seen: Array<[string, unknown]> = [];
    const watch = (o: object, path: string): unknown => new Proxy(o, { get: (t, k) => {
      const v = (t as Record<string | symbol, unknown>)[k];
      if (typeof v === "function") return (...a: unknown[]) => { seen.push([`${path}${String(k)}`, a.at(-1)]); return (v as (...x: unknown[]) => unknown)(...a); };
      return v && typeof v === "object" ? watch(v, `${path}${String(k)}.`) : v;
    } });
    s.refunds.push({ id: "re_x", amount: 5000, created: 1, status: "succeeded", metadata: {} });
    s.disputes = [{ id: "dp_1", status: "lost", amount: 5000, currency: "usd", created: 2 }];
    expect(await settlePlatformFee(watch(stripe, "") as Stripe, payment)).toBe("settled");
    expect(seen.map(([name]) => name)).toEqual(expect.arrayContaining(["charges.retrieve", "applicationFees.listRefunds", "refunds.list", "disputes.list", "applicationFees.createRefund"]));
    for (const [name, options] of seen) expect(options, name).toMatchObject({ timeout: 15_000, maxNetworkRetries: 1 });
  });
  it("an owner's own check asks about that studio only, without the hour's wait, and stops at its deadline", async () => {
    s.sweep = [payment];
    const now = new Date("2026-12-20T00:01:00Z");
    expect(await checkPlatformFees(now, { studioId: "st-1", deadline: Date.now() + 5_000 })).toMatchObject({ checked: 1, settled: 1 });
    expect(s.asked).toContainEqual(["eq", "studio_id", "st-1"]);
    expect(s.asked.filter((a) => (a as string[])[0] === "lt")).toEqual([]);
    expect(await checkPlatformFees(now, { studioId: "st-1", deadline: Date.now() - 1 })).toMatchObject({ settled: 0 });
  });
  it("the daily check takes the longest untried first and marks its turn, so payments that never settle cannot keep newer ones out", async () => {
    s.sweep = [payment];
    const now = new Date("2026-12-23T11:00:00Z");
    await checkPlatformFees(now);
    expect(s.order).toEqual([["platform_fee_tried_at", { ascending: true, nullsFirst: true }], ["charged_at", { ascending: true }]]);
    expect(s.updates).toEqual([{ platform_fee_tried_at: now.toISOString() }]);
    s.updates = []; s.sweep = Array.from({ length: 12 }, () => payment);
    await checkPlatformFees(now);
    expect(s.updates).toHaveLength(3);
  });
});
