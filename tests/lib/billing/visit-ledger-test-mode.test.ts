import { describe, expect, it, vi } from "vitest";
import { visitBalance } from "@/lib/billing/visit-payments-core";
import { visitMoneySummary } from "@/lib/billing/visit-money";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  position: {} as Record<string, unknown>,
  earlyPosition: null as Record<string, unknown> | null,
  refundsRead: false,
  noLiveAttempts: false,
}));
const client = () => ({
  from: (table: string) => {
    const q: Record<string, unknown> = {};
    let probe = false;
    let earlierCards = false;
    for (const m of ["select", "is", "not", "order", "limit", "in"]) q[m] = () => q;
    q.or = () => { earlierCards = true; return q; };
    q.eq = (col: string, v: unknown) => { if (col === "stripe_livemode" && v === true) probe = true; return q; };
    q.maybeSingle = async () => ({ data: (h.rows[table] ?? [])[0] ?? null, error: null });
    q.then = (res: (v: unknown) => unknown) => {
      if (table === "payment_refunds") h.refundsRead = true;
      return Promise.resolve({ data: (probe && h.noLiveAttempts) || earlierCards ? [] : h.rows[table] ?? [], error: null }).then(res);
    };
    return q;
  },
  rpc: async () => ({ data: [h.earlyPosition && !h.refundsRead ? h.earlyPosition : h.position], error: null }),
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));
const { loadVisitLedger } = await import("@/lib/billing/visit-payments");
const attempt = (id: string, live: unknown) => ({ id, amount_cents: 10000, status: "succeeded", created_at: "2026-11-27T10:00:00Z", receipt_sent_at: null, refund_status: null, refund_amount_cents: null, stripe_livemode: live });
function seed(live: unknown) {
  h.rows = {
    visit_bills: [{ id: "b", total_cents: 22500, currency: "cad", reference_fee_cents: null, fee_adjustment_reason: null, created_at: "t" }],
    visit_external_payments: [],
    payment_charge_attempts: [attempt("a1", live)],
    payment_refunds: [{ id: "r1", amount_cents: 4000, kind: "payment_reversal", status: "succeeded", attempt_id: "a1", external_payment_id: null, requested_at: "2026-11-27T10:03:00Z", platform_fee_returned_cents: null, legacy: false, source: "hone" }],
    payment_refund_reviews: [],
  };
  h.position = {
    bill_id: "b", currency: "cad", total_cents: 22500, confirmed_cents: 0, pending_cents: 0,
    card_cents: live === true ? 10000 : 0, refunded_cents: 4000, review_open: false,
    outstanding_cents: live === true ? 12500 : 22500,
    test_card_room_cents: live === true || h.noLiveAttempts ? 12500 : 22500,
  };
  h.earlyPosition = null;
  h.refundsRead = false;
}
describe("loadVisitLedger marks TEST-mode card entries with the statement's signal", () => {
  it.each([[true, false], [false, true], [null, true], [undefined, true], ["true", true]])("stripe_livemode %j -> test %j for the card and its refund", async (live, test) => {
    seed(live);
    const out = await loadVisitLedger("s", "ap");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.ledger.cards[0].test === true).toBe(test);
    expect(out.ledger.refunds[0].test === true).toBe(test);
  });
});
describe("studioLive when the studio has no live charge yet (0394 card wall)", () => {
  it("is the database position only (false here in both deployments); cardAssumesLive follows the deployment, so only the card path mirrors the trigger", async () => {
    h.noLiveAttempts = true;
    try {
      seed(false);
      const prev = process.env.STRIPE_SECRET_KEY;
      process.env.STRIPE_SECRET_KEY = "sk_test_x";
      const test = await loadVisitLedger("s", "ap");
      process.env.STRIPE_SECRET_KEY = "sk_live_x";
      const live = await loadVisitLedger("s", "ap");
      if (prev === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = prev;
      expect(test.ok && test.ledger.studioLive).toBe(false);
      expect(live.ok && live.ledger.studioLive).toBe(false);
      expect(test.ok && test.ledger.cardAssumesLive).toBe(false);
      expect(live.ok && live.ledger.cardAssumesLive).toBe(true);
    } finally { h.noLiveAttempts = false; }
  });
});

function seedPendingReduction() {
  seed(true);
  h.rows.payment_refunds = [{ ...h.rows.payment_refunds[0] as object, kind: "price_reduction", status: "pending_stripe" }];
  h.rows.visit_bills = [{ ...h.rows.visit_bills[0] as object, id: "reduced-bill", total_cents: 18500 }];
  h.position = { ...h.position, bill_id: "reduced-bill", total_cents: 18500, refunded_cents: 0 };
}

describe("reads one consistent collection capacity during a pending price reduction", () => {
  it("refuses an older bill combined with the new pending refund", async () => {
    seedPendingReduction();
    h.rows.visit_bills = [{ ...h.rows.visit_bills[0] as object, id: "b", total_cents: 22500 }];
    h.earlyPosition = { ...h.position, bill_id: "b", total_cents: 22500 };
    await expect(loadVisitLedger("s", "ap")).resolves.toEqual({ ok: false });
  });

  it("refuses the revised bill combined with the older refund list", async () => {
    seedPendingReduction();
    h.rows.payment_refunds = [];
    await expect(loadVisitLedger("s", "ap")).resolves.toEqual({ ok: false });
  });

  it("keeps the original $125 collectable and the refund pending for a consistent 0478 read", async () => {
    seedPendingReduction();
    const result = await loadVisitLedger("s", "ap");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(visitBalance(result.ledger)).toMatchObject({ collectableCents: 12500, cardCollectableCents: 12500, owedCents: 12500 });
    expect(visitMoneySummary(result.ledger)).toMatchObject({ refundedCents: 0, refundPendingCents: 4000, final: false });
  });

  it("refuses an older test-card capacity even when the real money capacity agrees", async () => {
    seedPendingReduction();
    h.position = { ...h.position, test_card_room_cents: 8500 };
    await expect(loadVisitLedger("s", "ap")).resolves.toEqual({ ok: false });
  });

  it("keeps the rest collected and reports money returned only after the price reduction settles", async () => {
    seedPendingReduction();
    h.rows.visit_external_payments = [{ id: "cash", method: "paid_cash", amount_cents: 12500, state: "confirmed", recorded_at: "t" }];
    h.rows.payment_refunds = [{ ...h.rows.payment_refunds[0] as object, status: "succeeded" }];
    h.position = { ...h.position, confirmed_cents: 12500, refunded_cents: 4000, outstanding_cents: 0, test_card_room_cents: 0 };
    const result = await loadVisitLedger("s", "ap");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(visitBalance(result.ledger)).toMatchObject({ collectableCents: 0, owedCents: 0 });
    expect(visitMoneySummary(result.ledger)).toMatchObject({ netCents: 18500, refundedCents: 4000, refundPendingCents: 0, final: true });
  });

  it("uses the pre-0478 capacity only when the authoritative read agrees with it", async () => {
    seedPendingReduction();
    h.position = { ...h.position, outstanding_cents: 8500, test_card_room_cents: 8500 };
    const result = await loadVisitLedger("s", "ap");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(visitBalance(result.ledger)).toMatchObject({ collectableCents: 8500, cardCollectableCents: 8500, owedCents: 8500 });
    expect(visitMoneySummary(result.ledger)).toMatchObject({ refundedCents: 0, refundPendingCents: 4000, final: false });
  });
});
