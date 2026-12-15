// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Sam, 7 Dec: the billed visit's appointment row and its payments panel give one refund answer.
// Both sides run their real loaders over the same rows and are compared on what they RENDER.

vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => (globalThis as { __db?: unknown }).__db }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  prepareSplitCardPaymentAction: vi.fn(), recordExternalPaymentAction: vi.fn(), refundExternalPaymentAction: vi.fn(), runSplitCardPaymentAction: vi.fn(),
  confirmTransferAction: vi.fn(), sendSplitCardReceiptAction: vi.fn(), refundCardPaymentAction: vi.fn(), voidTransferAction: vi.fn(),
  cancelSplitCardAttemptAction: vi.fn(), recheckCardRefundAction: vi.fn(), resolveRefundReviewAction: vi.fn(),
  markRefundReviewedAction: vi.fn(async () => ({ ok: true, code: "reviewed", note: { tone: "ok", message: "Marked reviewed." }, state: null })),
}));
vi.mock("@/components/checkout-button", async () => {
  const { createElement: ce } = await import("react");
  return { CheckoutButton: ({ label }: { label?: string }) => ce("button", null, label ?? "Checkout") };
});
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: (props: { href: string; children?: unknown }) => react.createElement("a", { href: props.href }, props.children as never),
    useLinkStatus: () => ({ pending: false }),
  };
});

const { readBilledVisits } = await import("@/lib/billing/billed-visits");
const { billedVisitPaymentState, billedRefundReviewedNote } = await import("@/lib/billing/appointment-payment-state");
const actions = await import("@/app/(app)/visit-payment-actions");
const { loadVisitLedger } = await import("@/lib/billing/visit-payments");
const { aggregateRefundGaps, visitBalance } = await import("@/lib/billing/visit-payments-core");
const { SplitVisitPayments } = await import("@/components/split-visit-payments");
const { AppointmentCheckoutCell } = await import("@/components/appointment-checkout-cell");

const STUDIO = "11111111-1111-4111-8111-111111111111";
const APPT = "22222222-2222-4222-8222-222222222222";
const CARD_1 = "33333333-3333-4333-8333-333333333331";
const CARD_2 = "33333333-3333-4333-8333-333333333332";
const EXT = "44444444-4444-4444-8444-444444444444";
const CHARGE = 5000;
const PART = 1000;

type Row = Record<string, unknown>;
type Refund = { on: string; status: "pending_stripe" | "succeeded" | "failed"; at: string | null; legacy?: boolean; dashboard?: boolean; reviewed?: boolean };
type Scenario = { name: string; cards: string[]; external: boolean; refunds: Refund[]; aggregate?: { card: string; status: "succeeded" | "pending_stripe"; cents: number } };

// Postgres ORDER BY requested_at: ascending, NULLs last, ties in insertion order.
function byRequestedAt(rows: Row[]): Row[] {
  return rows.map((r, i) => ({ r, i })).sort((a, b) => {
    const x = a.r.requested_at as string | null, y = b.r.requested_at as string | null;
    if (x === y) return a.i - b.i;
    if (x === null) return 1;
    if (y === null) return -1;
    return x < y ? -1 : 1;
  }).map(({ r }) => r);
}

function database(s: Scenario) {
  const cardCents = CHARGE * s.cards.length;
  const confirmedCents = s.external ? CHARGE : 0;
  const totalCents = cardCents + confirmedCents;
  const attempts: Row[] = s.cards.map((id) => ({
    id, appointment_id: APPT, studio_id: STUDIO, status: "succeeded", amount_cents: CHARGE, currency: "cad", stripe_livemode: true,
    created_at: "2026-12-01T09:00:00Z", receipt_sent_at: null,
    refund_status: s.aggregate?.card === id ? s.aggregate.status : null, refund_amount_cents: s.aggregate?.card === id ? s.aggregate.cents : null,
  }));
  const refunds: Row[] = s.refunds.map((r, i) => ({
    id: `rf_${i}`, appointment_id: APPT, attempt_id: r.on === EXT ? null : r.on, external_payment_id: r.on === EXT ? EXT : null,
    amount_cents: PART, kind: "payment_reversal", status: r.status, requested_at: r.at, legacy: r.legacy === true,
    source: r.dashboard ? "stripe_dashboard" : null, platform_fee_returned_cents: null,
  }));
  const tables: Record<string, Row[]> = {
    visit_bills: [{ id: "bill_1", appointment_id: APPT, total_cents: totalCents, currency: "cad", reference_fee_cents: null, fee_adjustment_reason: null, created_at: "2026-12-01T08:00:00Z" }],
    visit_external_payments: s.external ? [{ id: EXT, appointment_id: APPT, method: "paid_cash", amount_cents: CHARGE, state: "confirmed", recorded_at: "2026-12-01T09:30:00Z", note: null }] : [],
    payment_refunds: refunds,
    payment_charge_attempts: attempts,
    payment_refund_reviews: [],
    studio_payment_settings: [{ studio_id: STUDIO }],
  };
  // The position RPC is the database's own total; it counts succeeded rows and the aggregate the rows do not itemise.
  const refundedCents = refunds.filter((r) => r.status === "succeeded").reduce((n, r) => n + (r.amount_cents as number), 0)
    + attempts.reduce((n, a) => {
      const mine = refunds.filter((r) => r.attempt_id === a.id);
      const sum = (st: string) => mine.filter((r) => r.status === st).reduce((m, r) => m + (r.amount_cents as number), 0);
      return n + aggregateRefundGaps({ id: a.id as string, amountCents: CHARGE, refundStatus: a.refund_status as string | null, refundAmountCents: a.refund_amount_cents as number | null }, sum("succeeded"), sum("pending_stripe")).succeededGapCents;
    }, 0);
  return {
    from(table: string) {
      let ordered = false;
      let earlierCards = false;
      const q: Record<string, unknown> = {};
      const self = () => q;
      Object.assign(q, {
        select: self, eq: self, is: self, not: self, in: self, range: self, limit: self,
        or: () => { earlierCards = true; return q; },
        order: () => { ordered = true; return q; },
        maybeSingle: () => Promise.resolve({ data: (tables[table] ?? [])[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => {
          const rows = earlierCards ? [] : tables[table] ?? [];
          return res({ data: table === "payment_refunds" && ordered ? byRequestedAt(rows) : rows, error: null });
        },
      });
      return q;
    },
    rpc: async (fn: string) => fn === "get_payment_refund_failure_reviews"
      ? { data: s.refunds.flatMap((r, i) => (r.reviewed && r.status === "failed" ? [{ refund_id: `rf_${i}`, appointment_id: APPT, reviewed_by_name: OWNER_NAME, reviewed_at: "2026-12-04T15:00:00Z", studio_time_zone: "America/Toronto" }] : [])), error: null }
      : { data: [{ bill_id: "bill_1", currency: "cad", total_cents: totalCents,
          confirmed_cents: confirmedCents, pending_cents: 0, card_cents: cardCents,
          refunded_cents: refundedCents, outstanding_cents: 0, test_card_room_cents: 0,
          review_open: false }], error: null },
  };
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

async function rowSays(s: Scenario): Promise<string> {
  (globalThis as { __db?: unknown }).__db = database(s);
  const load = await readBilledVisits((globalThis as { __db?: never }).__db as never, STUDIO, [APPT]);
  if (!load.ok) throw new Error(`${s.name}: the row read failed`);
  const bill = load.billed.get(APPT)!;
  const state = billedVisitPaymentState(bill, (bill.cards ?? []).map((c) => ({ status: c.status, amount_cents: c.amountCents, currency: c.currency })));
  return text(renderToStaticMarkup(createElement(AppointmentCheckoutCell, { appointmentId: APPT, status: "completed", paymentState: state, billed: true, refundReviewedNote: billedRefundReviewedNote(bill) } as never) as ReactNode));
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

async function panelSays(s: Scenario): Promise<string> {
  (globalThis as { __db?: unknown }).__db = database(s);
  const load = await loadVisitLedger(STUDIO, APPT);
  if (!load.ok) throw new Error(`${s.name}: the panel read failed`);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: APPT, currency: "cad", state: { ledger: load.ledger, balance: visitBalance(load.ledger) }, onChanged: () => {} } as never)));
  const said = host.querySelector('[data-testid="split-history"]')?.textContent ?? "";
  act(() => root!.unmount());
  host.remove();
  root = null;
  host = null;
  return said;
}

const REVIEW = "Refund needs review";
const OWNER_NAME = "Ana Owner";
const REVIEWED = `Refund reviewed by ${OWNER_NAME} on Dec 4, 2026`;
const PENDING_ROW = "Refund pending";
const PENDING_PANEL = "Checking refund status";

function scenarios(): Scenario[] {
  const out: Scenario[] = [];
  const statuses = ["pending_stripe", "succeeded", "failed"] as const;
  const dates = ["2026-12-02T10:00:00Z", "2026-12-03T10:00:00Z"];
  for (const cards of [[CARD_1], [CARD_1, CARD_2]]) {
    for (const first of statuses) {
      out.push({ name: `${cards.length} card(s): ${first}`, cards, external: false, refunds: [{ on: CARD_1, status: first, at: dates[0] }] });
      for (const second of statuses) {
        out.push({ name: `${cards.length} card(s): ${first} > ${second}`, cards, external: false, refunds: [{ on: CARD_1, status: first, at: dates[0] }, { on: CARD_1, status: second, at: dates[1] }] });
        out.push({ name: `${cards.length} card(s): ${first} > ${second}, written in the other order`, cards, external: false, refunds: [{ on: CARD_1, status: second, at: dates[1] }, { on: CARD_1, status: first, at: dates[0] }] });
        if (cards.length === 2) {
          out.push({ name: `2 cards: card 1 ${first}, card 2 ${second}`, cards, external: false, refunds: [{ on: CARD_1, status: first, at: dates[0] }, { on: CARD_2, status: second, at: dates[1] }] });
        }
      }
      out.push({ name: `${cards.length} card(s): a dashboard refund ${first}`, cards, external: false, refunds: [{ on: CARD_1, status: first, at: dates[0], dashboard: true }] });
      out.push({ name: `${cards.length} card(s): an older (legacy) refund row ${first}`, cards, external: false, refunds: [{ on: CARD_1, status: first, at: dates[0], legacy: true }] });
      out.push({ name: `${cards.length} card(s): ${first} with no date, then failed`, cards, external: false, refunds: [{ on: CARD_1, status: first, at: null }, { on: CARD_1, status: "failed", at: dates[0] }] });
      out.push({ name: `${cards.length} card(s): failed, then ${first} with no date`, cards, external: false, refunds: [{ on: CARD_1, status: "failed", at: dates[0] }, { on: CARD_1, status: first, at: null }] });
      out.push({ name: `${cards.length} card(s): a cash refund ${first}`, cards, external: true, refunds: [{ on: EXT, status: first, at: dates[0] }] });
      out.push({ name: `${cards.length} card(s): a cash refund ${first} beside a failed card refund`, cards, external: true, refunds: [{ on: CARD_1, status: "failed", at: dates[0] }, { on: EXT, status: first, at: dates[1] }] });
    }
    for (const status of ["succeeded", "pending_stripe"] as const) {
      out.push({ name: `${cards.length} card(s): failed row, then a whole-payment ${status} recorded only on the attempt`, cards, external: false,
        refunds: [{ on: CARD_1, status: "failed", at: dates[0] }], aggregate: { card: CARD_1, status, cents: CHARGE } });
    }
  }
  return [...out, ...out.filter((s) => s.refunds.some((r) => r.status === "failed")).flatMap((s) => [
    { ...s, name: `${s.name} (every failed refund marked reviewed)`, refunds: s.refunds.map((r) => (r.status === "failed" ? { ...r, reviewed: true } : r)) },
    { ...s, name: `${s.name} (the first failed refund marked reviewed)`, refunds: s.refunds.map((r, i) => (i === s.refunds.findIndex((x) => x.status === "failed") ? { ...r, reviewed: true } : r)) },
  ])];
}

describe("a billed visit's row and payments panel render one refund answer", () => {
  it("the panel's failed refund line reads Refund needs review and keeps its amount", async () => {
    const said = await panelSays({ name: "failed", cards: [CARD_1], external: false, refunds: [{ on: CARD_1, status: "failed", at: "2026-12-02T10:00:00Z" }] });
    expect(said).toContain(REVIEW);
    expect(said).toContain("$10.00");
    expect(said).not.toMatch(/Failed/);
  });

  it("a failed refund that another refund on the same payment followed keeps Failed on the panel and clears the row", async () => {
    const s: Scenario = { name: "failed > succeeded", cards: [CARD_1], external: false, refunds: [
      { on: CARD_1, status: "failed", at: "2026-12-02T10:00:00Z" }, { on: CARD_1, status: "succeeded", at: "2026-12-03T10:00:00Z" },
    ] };
    expect(await panelSays(s)).not.toContain(REVIEW);
    expect(await rowSays(s)).not.toContain(REVIEW);
  });

  it("a failed refund the owner marked reviewed says who and when on the row and the panel, stays in the history, and offers no second mark", async () => {
    const s: Scenario = { name: "failed, reviewed", cards: [CARD_1], external: false, refunds: [{ on: CARD_1, status: "failed", at: "2026-12-02T10:00:00Z", reviewed: true }] };
    const row = await rowSays(s);
    expect(row).toContain(REVIEWED);
    expect(row).not.toContain(REVIEW);
    const panel = await panelSays(s);
    expect(panel).toContain(REVIEWED);
    expect(panel).toContain("$10.00");
    expect(panel).not.toContain(REVIEW);
    expect(panel).not.toContain("Mark reviewed");
  });

  it("a later refund on the same payment that fails again needs review again", async () => {
    const s: Scenario = { name: "failed (reviewed) > failed", cards: [CARD_1], external: false, refunds: [
      { on: CARD_1, status: "failed", at: "2026-12-02T10:00:00Z", reviewed: true }, { on: CARD_1, status: "failed", at: "2026-12-03T10:00:00Z" },
    ] };
    expect(await rowSays(s)).toContain(REVIEW);
    expect(await rowSays(s)).not.toContain(REVIEWED);
    expect(await panelSays(s)).toContain(REVIEW);
  });

  it("the panel's Mark reviewed button sends that refund to the owner command", async () => {
    (globalThis as { __db?: unknown }).__db = database({ name: "failed", cards: [CARD_1], external: false, refunds: [{ on: CARD_1, status: "failed", at: "2026-12-02T10:00:00Z" }] });
    const load = await loadVisitLedger(STUDIO, APPT);
    if (!load.ok) throw new Error("the panel read failed");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: APPT, currency: "cad", state: { ledger: load.ledger, balance: visitBalance(load.ledger) }, onChanged: () => {} } as never)));
    const button = host.querySelector<HTMLButtonElement>('[data-testid="split-mark-reviewed"]');
    expect(button?.textContent).toBe("Mark reviewed");
    await act(async () => { button!.click(); });
    const sent = vi.mocked(actions.markRefundReviewedAction).mock.calls[0]?.[0] as FormData;
    expect(sent.get("refund_id")).toBe("rf_0");
    expect(sent.get("appointment_id")).toBe(APPT);
  });

  const all = scenarios();
  it("covers the widened sweep", () => {
    expect(all.length).toBeGreaterThan(80);
    expect(all.filter((s) => s.refunds.some((r) => r.reviewed)).length).toBeGreaterThan(80);
  });

  it("in every scenario the row says Refund needs review exactly when the panel does, Refund pending exactly when the panel is checking a refund, and Refund reviewed exactly when the panel shows a reviewed refund and none needs review", async () => {
    const wrong: string[] = [];
    const seen = { review: 0, pending: 0, neither: 0, reviewed: 0 };
    for (const s of all) {
      const row = await rowSays(s);
      const panel = await panelSays(s);
      seen[panel.includes(REVIEW) ? "review" : panel.includes(PENDING_PANEL) ? "pending" : "neither"] += 1;
      const panelReview = panel.includes(REVIEW);
      const rowReview = row.includes(REVIEW);
      const rowPending = row.includes(PENDING_ROW);
      const panelPending = !panelReview && panel.includes(PENDING_PANEL);
      const rowReviewed = row.includes(REVIEWED);
      const panelReviewed = !panelReview && panel.includes(REVIEWED);
      if (panelReviewed) seen.reviewed += 1;
      if (rowReview !== panelReview || rowPending !== panelPending || rowReviewed !== panelReviewed) wrong.push(`${s.name}: row="${row}" panel="${panel}"`);
    }
    expect(wrong, wrong.slice(0, 12).join("\n")).toEqual([]);
    expect(seen.review).toBeGreaterThan(10);
    expect(seen.pending).toBeGreaterThan(10);
    expect(seen.neither).toBeGreaterThan(10);
    expect(seen.reviewed).toBeGreaterThan(10);
  });
});
