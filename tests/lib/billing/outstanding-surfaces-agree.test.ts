import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_ID, SCENARIO_NOW, PART_PAID_SCENARIOS, SCENARIOS, STUDIO, fakeSupabase, scenarioRows, type Rows, type Scenario } from "../finance/fixtures/recorded-tax-scenarios";

const db = vi.hoisted(() => ({ rows: {} as Rows, queried: [] as string[] }));
const owner = { id: "p", role: "owner" };
const studio = { ...STUDIO, name: "Synthetic" };
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: Record<string, unknown>) => createElement("a", { href: String(href) }, children as never), useLinkStatus: () => ({ pending: false }) }));
vi.mock("@/components/checkout-button", () => ({ CheckoutButton: ({ label = "Checkout" }: { label?: string }) => createElement("button", null, label) }));
vi.mock("@/components/quick-checkout-modal", () => ({ QuickCheckoutModal: () => null }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({}));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: owner, studio }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(db) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeSupabase(db) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }) }));

const { loadOutstandingBalances } = await import("@/lib/billing/outstanding-list");
const { loadUnpaidAttention } = await import("@/lib/dashboard/unpaid-attention");
const { loadOwnerClientStatement } = await import("@/lib/finance/owner-client-statement");
const { loadBillingTabView } = await import("@/app/(app)/clients/[id]/_profile/tabs/billing-data");
const { readOutstandingPart } = await import("@/lib/practice-finance/outstanding-part");
const { getAppointmentSettlements } = await import("@/lib/billing/appointment-settlement");
const { readSettledFeeTax } = await import("@/lib/billing/settled-fee-tax");
const { completedCheckoutRoute } = await import("@/components/completed-visit-checkout");
const { AppointmentSettlementControls } = await import("@/components/appointment-settlement-controls");
const { loadStatementView } = await import("@/lib/finance/statement-read");
const { StatementView } = await import("@/app/(app)/financials/statement/statement-view");
const { appointmentPartPaid, appointmentUnconfirmedCents, getAppointmentPaymentStates, isBilledVisit } = await import("@/lib/billing/appointment-payment-state");
const { AppointmentCheckoutCell } = await import("@/components/appointment-checkout-cell");
const { default: OutstandingBalancesPage } = await import("@/app/(app)/financials/outstanding/page");

const ALL = [...SCENARIOS, ...PART_PAID_SCENARIOS];
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const list = () => loadOutstandingBalances({ studioId: STUDIO.id, studioTimezone: STUDIO.timezone, viewerIsOwner: true, now: SCENARIO_NOW });

async function listOwed(): Promise<Scenario["owed"]> {
  const r = await list();
  if (!r.ok) throw new Error("list read failed");
  if (r.unverifiable.length > 0) return "not_established";
  return r.clients[0]?.totals[0]?.cents ?? 0;
}

async function dashboardOwed(): Promise<Scenario["owed"]> {
  const r = await loadUnpaidAttention({ studioId: STUDIO.id, studioTimezone: STUDIO.timezone, viewerIsOwner: true, now: SCENARIO_NOW, windowDays: null });
  if (!r.ok) throw new Error("dashboard read failed");
  if (r.unlisted > 0) return "not_established";
  return r.items[0]?.balance.kind === "owed" ? r.items[0].balance.outstandingCents : 0;
}

async function statementOwed(): Promise<Scenario["owed"]> {
  const r = await loadOwnerClientStatement({ practitioner: owner, studio, clientId: CLIENT_ID, monthParam: undefined, viewParam: "history", now: SCENARIO_NOW });
  if (!r.ok) throw new Error(r.reason);
  return r.document.balanceDue.kind === "established" ? r.document.balanceDue.cents : "not_established";
}

async function booksOwed(): Promise<Scenario["owed"]> {
  const r = await readOutstandingPart({ practitioner: owner, studio } as never, SCENARIO_NOW);
  if (r.status !== "included") throw new Error(r.reason);
  return r.unverifiedVisits > 0 ? "not_established" : (r.rows[0]?.balanceCents ?? 0);
}

async function checkout() {
  const load = await getAppointmentSettlements(STUDIO.id, ["a1"], true);
  if (!load.ok) throw new Error("settlement read failed");
  const live = load.byAppointmentId.get("a1") ?? null;
  return { live, tax: await readSettledFeeTax(STUDIO.id, live) };
}

beforeEach(() => {
  vi.useFakeTimers({ now: SCENARIO_NOW, toFake: ["Date"] });
  vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
  db.rows = {};
  db.queried = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the Outstanding list, Statements, the client profile, the dashboard and Books show one balance", () => {
  it.each(ALL)("$name", async (s) => {
    db.rows = scenarioRows(s);
    const seen = { list: await listOwed(), statement: await statementOwed(), dashboard: await dashboardOwed(), books: await booksOwed() };
    expect(seen).toEqual({ list: s.owed, statement: s.owed, dashboard: s.owed, books: s.owed });

    const profile = await loadBillingTabView({ activeTab: "billing", practitioner: owner, studio, clientId: CLIENT_ID, now: SCENARIO_NOW });
    if (!profile?.ok) throw new Error("profile read failed");
    expect(profile.outstanding).toBe(typeof s.owed === "number" ? `${dollars(s.owed)} CAD` : "Not established");
    expect(profile.outstandingTax).toBe(s.tax);

    const page = renderToStaticMarkup(await OutstandingBalancesPage({ searchParams: Promise.resolve({}) }));
    if (typeof s.owed === "number" && s.owed > 0) expect(page).toContain(`${dollars(s.owed)} CAD owed`);
    else expect(page).not.toContain(" owed");
    if (s.tax) expect(page).toContain(s.tax);
    else expect(page).not.toContain("outstanding-visit-tax");
    expect(db.queried.filter((t) => t.startsWith("studio_tax"))).toEqual([]);
  });
});

const figures = (p: { totalCents: number; paidCents: number; owedCents: number } | null | undefined) => (p ? { total: p.totalCents, paid: p.paidCents, owed: p.owedCents } : null);

async function studioStatement() {
  const view = await loadStatementView(owner, STUDIO, "2026-10", "cad", fakeSupabase(db) as never);
  if (view.access !== "granted" || !view.ok) throw new Error("studio statement read failed");
  const html = renderToStaticMarkup(createElement(StatementView, { view, currency: "cad", format: (c: number) => `${dollars(c)} CAD` } as never));
  return { view, row: html.slice(html.indexOf('aria-labelledby="stmt-visits"')) };
}

async function appointmentCell() {
  const states = await getAppointmentPaymentStates(STUDIO.id, ["a1"], STUDIO.timezone, true);
  const state = states.get("a1");
  const partPaid = appointmentPartPaid(states, "a1");
  return { state, partPaid, html: renderToStaticMarkup(createElement(AppointmentCheckoutCell, { appointmentId: "a1", status: "completed", paymentState: state, billed: isBilledVisit(states, "a1"), partPaid, unconfirmedCents: appointmentUnconfirmedCents(states, "a1") } as never)) };
}

describe("a part payment reads Part paid with one total, paid and balance owing on every surface", () => {
  it.each(ALL)("$name", async (s) => {
    db.rows = scenarioRows(s);
    const expected = s.part ? { total: s.part.total, paid: s.part.paid, owed: s.part.owed } : null;
    const load = await list();
    const unpaid = await loadUnpaidAttention({ studioId: STUDIO.id, studioTimezone: STUDIO.timezone, viewerIsOwner: true, now: SCENARIO_NOW, windowDays: null });
    const books = await readOutstandingPart({ practitioner: owner, studio } as never, SCENARIO_NOW);
    if (!load.ok || !unpaid.ok || books.status !== "included") throw new Error("read failed");
    const cell = await appointmentCell();
    const studioView = await studioStatement();
    const balance = studioView.view.visitBalances.a1;
    expect({
      list: figures(load.clients[0]?.visits[0]?.partPaid),
      dashboard: figures(unpaid.items[0]?.partPaid),
      books: figures(books.rows[0]?.partPaid),
      cell: figures(cell.partPaid),
      studioStatement: figures(balance?.kind === "part" ? balance.partPaid : null),
    }).toEqual({ list: expected, dashboard: expected, books: expected, cell: expected, studioStatement: expected });

    const profile = await loadBillingTabView({ activeTab: "billing", practitioner: owner, studio, clientId: CLIENT_ID, now: SCENARIO_NOW });
    if (!profile?.ok) throw new Error("profile read failed");
    expect(profile.rows[0].status === "Part paid").toBe(Boolean(s.part));
    if (s.part) expect(profile.rows[0].balance).toBe(s.part.text);

    const page = renderToStaticMarkup(await OutstandingBalancesPage({ searchParams: Promise.resolve({}) }));
    for (const html of [page, cell.html, studioView.row]) {
      if (s.part) {
        expect(html).toContain("Part paid");
        expect(html).toContain(s.part.text);
      } else expect(html).not.toContain("Part paid");
    }
    if (s.owed !== 0) expect(cell.html).not.toMatch(/>\s*Paid(<| ·)/);
    expect(studioView.view.statement.all.collectedCents).toBe(s.collected);
  });

  it.each(ALL.filter((s) => s.owed === "not_established"))("no balance and no paid claim while the money is unconfirmed: $name", async (s) => {
    db.rows = scenarioRows(s);
    const page = renderToStaticMarkup(await OutstandingBalancesPage({ searchParams: Promise.resolve({}) }));
    const profile = await loadBillingTabView({ activeTab: "billing", practitioner: owner, studio, clientId: CLIENT_ID, now: SCENARIO_NOW });
    if (!profile?.ok) throw new Error("profile read failed");
    expect(page).toContain("Payment not confirmed");
    expect(profile.rows[0]).toMatchObject({ status: "Payment not confirmed", balance: null });
    for (const html of [(await studioStatement()).row, page, (await appointmentCell()).html]) expect(html).not.toMatch(/Remaining balance|Part paid|>\s*Paid(<| ·)/);
  });
});

const outstandingPage = async () => renderToStaticMarkup(await OutstandingBalancesPage({ searchParams: Promise.resolve({}) }));
const rowsOf = (rows: Rows) => scenarioRows({ rows } as Scenario);
const refundedCard = (over: Record<string, unknown> = {}) => ({
  id: "p1", created_at: "2026-10-01T16:00:00Z", studio_id: "s1", charge_reason: "session_payment", session_id: "ss1", appointment_id: "a1", visit_bill_id: null, status: "succeeded",
  amount_cents: 10000, currency: "cad", refund_status: "succeeded", refund_amount_cents: 10000, stripe_refund_status: "succeeded", stripe_refund_id: "re_1", stripe_charge_refund_event_id: "evt_1",
  stripe_livemode: true, stripe_payment_intent_id: "pi_1", ...over,
});

describe("a visit covered only by an unconfirmed payment", () => {
  it("shows the balance and the unconfirmed amount apart, where the owner sees amounts", async () => {
    db.rows = scenarioRows(PART_PAID_SCENARIOS.find((s) => s.name.startsWith("only an unconfirmed"))!);
    const page = await outstandingPage();
    expect(page).toContain("$113.00 CAD owed");
    expect(page).toContain("Payment not confirmed $113.00");
    expect(page).toContain(">Collect<");
    const cell = await appointmentCell();
    expect(cell.html).toContain("Not paid yet");
    expect(cell.html).toContain("Payment not confirmed $113.00");
    const profile = await loadBillingTabView({ activeTab: "billing", practitioner: owner, studio, clientId: CLIENT_ID, now: SCENARIO_NOW });
    expect(profile?.ok && profile.rows[0].balance).toBe("Remaining balance $113.00 · Payment not confirmed $113.00");
  });
});

describe("a visit left out of the total says why", () => {
  it.each([
    ["a card payment refunded in full", { payment_charge_attempts: [refundedCard()] }, "Refunded"],
    ["a card payment refunded in part", { payment_charge_attempts: [refundedCard({ refund_amount_cents: 3000 })] }, "A refund was recorded; what is still owed is not confirmed"],
    ["a service with no price", { services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: null }] }, "No payment recorded · Fee not recorded"],
    ["money recorded with no fee", { services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: null }], appointment_settlements: [{ id: "st1", studio_id: "s1", appointment_id: "a1", method: "paid_cash", amount_cents: 5000, quoted_amount_cents: null, currency: "cad", superseded_at: null }] }, "Fee not recorded"],
  ] as Array<[string, Rows, string]>)("%s", async (_name, rows, words) => {
    db.rows = rowsOf(rows);
    const page = await outstandingPage();
    expect(page).toContain(`· ${words}</span>`);
    expect(page).not.toContain("Payment not confirmed");
  });
  it.each([
    ["a card payment still pending", { payment_charge_attempts: [refundedCard({ status: "pending_stripe", refund_status: null, refund_amount_cents: null, stripe_refund_status: null })], appointment_settlements: [{ id: "st1", studio_id: "s1", appointment_id: "a1", method: "still_owes", amount_cents: 10000, quoted_amount_cents: 10000, currency: "cad", superseded_at: null }] }],
    ["a payment noted on the chart", { sessions: [{ id: "ss1", studio_id: "s1", appointment_id: "a1", deleted_at: null, price_paid_cents: 10000 }] }],
  ] as Array<[string, Rows]>)("%s keeps Payment not confirmed", async (_name, rows) => {
    db.rows = rowsOf(rows);
    expect(await outstandingPage()).toContain("· Payment not confirmed</span>");
  });
});

describe("a part payment recorded without a split bill", () => {
  const NOTE = "Hone cannot record another payment for this visit yet.";
  it.each(ALL.filter((s) => typeof s.owed === "number" && s.owed > 0))("Collect takes the rest: $name", async (s) => {
    db.rows = scenarioRows(s);
    const page = await outstandingPage();
    expect(page).toContain(s.part ? ">Collect balance<" : ">Collect<");
    expect(page).not.toContain(NOTE);
    expect(page).not.toContain('href="/calendar/a1"');
    if (s.part) expect(page).toContain(`Remaining balance ${dollars(s.owed as number)}`);
    const unpaid = await loadUnpaidAttention({ studioId: STUDIO.id, studioTimezone: STUDIO.timezone, viewerIsOwner: true, now: SCENARIO_NOW, windowDays: null });
    expect(unpaid.ok && unpaid.items[0].secondPaymentBlocked).toBe(false);
  });
  it("a visit that also holds card money outside a bill still cannot take the rest", async () => {
    db.rows = rowsOf({ payment_charge_attempts: [refundedCard({ refund_amount_cents: 7000 })], appointment_settlements: [{ id: "st1", studio_id: "s1", appointment_id: "a1", method: "paid_cash", amount_cents: 1000, quoted_amount_cents: 10000, currency: "cad", superseded_at: null }] });
    const page = await outstandingPage();
    expect(page).toContain(NOTE);
    expect(page).toContain('href="/calendar/a1"');
    expect(page).not.toContain(">Collect");
  });
  it("$0 recorded as collected can be collected too", async () => {
    db.rows = rowsOf({ appointment_settlements: [{ id: "st1", studio_id: "s1", appointment_id: "a1", method: "paid_cash", amount_cents: 0, quoted_amount_cents: 10000, currency: "cad", superseded_at: null }] });
    const page = await outstandingPage();
    expect(page).toContain("$100.00 CAD owed");
    expect(page).toContain(">Collect<");
    expect(page).not.toContain(NOTE);
  });
  it.each([[true, true], [true, false], [false, true]])("the chart offers it to the owner beside the balance (owner: %s, on the chart: %s)", (isOwner, onTheChart) => {
    const html = renderToStaticMarkup(createElement(AppointmentSettlementControls, { appointmentId: "a1", isOwner, collectBalance: onTheChart ? createElement("button", null, "Collect balance") : null, settledMethod: "paid_cash", settledId: "st1", settledAmountCents: 5000, settledQuotedCents: 11300 } as never));
    expect(html).toContain("Remaining balance $63.00");
    expect(html.includes(">Collect balance<")).toBe(isOwner && onTheChart);
    expect(html.includes(NOTE)).toBe(!(isOwner && onTheChart));
  });
  it("paid in full or still owing carries no such line", () => {
    for (const over of [{ settledMethod: "paid_cash", settledAmountCents: 11300 }, { settledMethod: "still_owes", settledAmountCents: 11300 }]) {
      expect(renderToStaticMarkup(createElement(AppointmentSettlementControls, { appointmentId: "a1", isOwner: true, settledId: "st1", settledQuotedCents: 11300, ...over } as never))).not.toContain(NOTE);
    }
  });
});

describe("checkout shows the same recorded amount", () => {
  it.each(ALL.filter((s) => typeof s.owed === "number" && s.owed > 0 && s.rows.appointment_settlements && !s.rows.visit_bills))("$name", async (s) => {
    db.rows = scenarioRows(s);
    const { live, tax } = await checkout();
    if (!live) throw new Error("no settlement");
    const html = renderToStaticMarkup(createElement(AppointmentSettlementControls, {
      appointmentId: "a1", isOwner: false, settledMethod: live.method, settledAmountCents: live.amountCents, settledQuotedCents: live.quotedAmountCents, settledSubtotalCents: live.subtotalCents, settledFeeTax: tax,
    } as never));
    expect(html).toContain(dollars(s.owed as number));
    if (s.tax) expect(html).toContain(s.tax);
    if (s.part) expect(html).toContain(s.part.text);
    if (live.method !== "still_owes") return;
    const route = completedCheckoutRoute({ ok: false, isOwner: true, settlement: { canRecord: true, quotedAmountCents: 10000, settledMethod: live.method, settledId: live.id, settledAmountCents: live.amountCents } } as never, { enabled: false, billed: false });
    expect(route).toMatchObject({ kind: "owed", owedCents: s.owed });
  });
});
