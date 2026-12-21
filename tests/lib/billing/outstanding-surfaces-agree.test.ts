import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_ID, SCENARIO_NOW, SCENARIOS, STUDIO, fakeSupabase, scenarioRows, type Rows, type Scenario } from "../finance/fixtures/recorded-tax-scenarios";

const db = vi.hoisted(() => ({ rows: {} as Rows, queried: [] as string[] }));
const owner = { id: "p", role: "owner" };
const studio = { ...STUDIO, name: "Synthetic" };
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: Record<string, unknown>) => createElement("a", { href: String(href) }, children as never), useLinkStatus: () => ({ pending: false }) }));
vi.mock("@/components/checkout-button", () => ({ CheckoutButton: () => null }));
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
const { default: OutstandingBalancesPage } = await import("@/app/(app)/financials/outstanding/page");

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
  it.each(SCENARIOS)("$name", async (s) => {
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

describe("checkout shows the same recorded amount", () => {
  it.each(SCENARIOS.filter((s) => typeof s.owed === "number" && s.owed > 0 && s.rows.appointment_settlements))("$name", async (s) => {
    db.rows = scenarioRows(s);
    const { live, tax } = await checkout();
    if (!live) throw new Error("no settlement");
    const html = renderToStaticMarkup(createElement(AppointmentSettlementControls, {
      appointmentId: "a1", isOwner: false, settledMethod: live.method, settledAmountCents: live.amountCents, settledQuotedCents: live.quotedAmountCents, settledSubtotalCents: live.subtotalCents, settledFeeTax: tax,
    } as never));
    expect(html).toContain(dollars(s.owed as number));
    if (s.tax) expect(html).toContain(s.tax);
    if (live.method !== "still_owes") return;
    const route = completedCheckoutRoute({ ok: false, isOwner: true, settlement: { canRecord: true, quotedAmountCents: 10000, settledMethod: live.method, settledId: live.id, settledAmountCents: live.amountCents } } as never, { enabled: false, billed: false });
    expect(route).toMatchObject({ kind: "owed", owedCents: s.owed });
  });
});
