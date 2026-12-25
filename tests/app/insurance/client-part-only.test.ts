// @vitest-environment jsdom
// On a visit where an insurer pays a part, nobody charges the client the insurer's part by accident, and an unreadable claim never means "no insurance".
// The real server actions and readers run here; only the database and the unrelated reads are stand-ins. How a person says "yes, the whole price" on
// purpose is not decided here: what is refused is the form as it stands, with the full price and nothing that says so.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_ID, PART_PAID_SCENARIOS, SCENARIO_NOW, STUDIO, fakeSupabase, scenarioRows, type Rows } from "../../lib/finance/fixtures/recorded-tax-scenarios";
import type { VisitLedger } from "@/lib/billing/visit-payments-core";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VISIT = "22222222-2222-4222-8222-222222222222";
type Cover = "insured" | "none" | "unreadable" | "throws" | "not_installed";
const S = vi.hoisted(() => ({
  cover: "insured" as string, splitSwitch: false, inserted: [] as Record<string, unknown>[], charged: [] as unknown[], attempt: { amount_cents: 20000, visit_bill_id: null } as Record<string, unknown>,
  rows: {} as Record<string, unknown>, ledger: null as unknown, rowsDb: { rows: {} as never, queried: [] as string[] }, useRows: false, portalRows: [] as unknown[],
}));

const rpc = async (name: string, args: Record<string, unknown> = {}) => {
  if (name === "platform_rollout_enabled_for") return { data: args.p_key === "split_payments" ? S.splitSwitch : args.p_key === "insurance", error: null };
  if (name === "list_client_part_paid_visits") return { data: S.portalRows, error: null };
  if (name === "studio_tax_active") return { data: false, error: null };
  if (name.startsWith("insurance_") || name === "visit_takes_bill_payments") {
    if (S.cover === "throws") throw new TypeError("fetch failed");
    if (S.cover === "unreadable") return { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
    if (S.cover === "not_installed") return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
    const insured = S.cover === "insured";
    if (name === "visit_takes_bill_payments") return { data: S.splitSwitch || insured, error: null };
    if (name === "insurance_visit_copay") return { data: [{ covered: insured, copay_cents: insured ? 3000 : null }], error: null };
    if (name === "insurance_waiting_visits") return { data: insured ? (args.p_appointment_ids as string[]) : [], error: null };
    if (name === "insurance_access") return { data: [{ available: true, enabled: true, role: "owner" }], error: null };
  }
  return { data: null, error: { code: "unexpected", message: name } };
};
const from = (table: string) => {
  const q: Record<string, unknown> = {};
  const chain = () => q;
  for (const k of ["select", "eq", "is", "in", "not", "order", "limit", "neq"]) q[k] = chain;
  q.maybeSingle = async () => ({ data: table === "payment_charge_attempts" ? { id: "att", session_id: "sess-1", appointment_id: VISIT, currency: "usd", status: "ready", ...S.attempt } : null, error: null });
  q.insert = (row: Record<string, unknown>) => { if (table === "payment_charge_attempts") S.inserted.push(row); return { select: () => ({ single: async () => ({ data: { id: "att" }, error: null }) }) }; };
  q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done);
  return q;
};
const client = () => (S.useRows ? { ...fakeSupabase(S.rowsDb), rpc } : { from, rpc });

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: async () => {} }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => S.useRows }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", role: "owner", active: true }, studio: { id: "s1", timezone: "America/Toronto" } }) }));
vi.mock("@/lib/billing/prepared-charge-expiry", () => ({ expireStalePreparedCharges: async () => ({ ok: true, expired: 0 }) }));
vi.mock("@/lib/billing/appointment-card-guard", async (actual) => ({ ...(await actual<object>()), checkAppointmentCardMoney: async () => "clear" }));
vi.mock("@/lib/billing/appointment-settlement", async (actual) => {
  const real = await actual<typeof import("@/lib/billing/appointment-settlement")>();
  return { ...real, getAppointmentSettlements: (...a: Parameters<typeof real.getAppointmentSettlements>) => (S.useRows ? real.getAppointmentSettlements(...a) : Promise.resolve({ ok: true, byAppointmentId: new Map() })) };
});
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: S.useRows ? { country: "CA", currency: "cad" } : { country: "US", currency: "usd" } }) }));
vi.mock("@/lib/billing/session-payment-eligibility", () => ({ getSessionPaymentEligibility: async () => ({
  eligible: true, appointment: { id: VISIT, status: "completed", startsAt: null }, client: { id: "c", name: "Uma Sample" }, card: { id: "card" }, cardAuthorization: { signatureId: "sig" },
  stripeAccountId: "acct_test", stripeCustomerId: "cus_test", stripePaymentMethodId: "pm_test", existingAttempts: [], jurisdiction: { country: "US", currency: "usd" },
}) }));
vi.mock("@/lib/billing/authoritative-session-payment", async (actual) => ({ ...(await actual<object>()), getAuthoritativeSessionPaymentAmount: async () => ({
  ok: true, appointmentId: VISIT, result: { kind: "resolved", amountCents: 20000, source: "service_price", serviceName: "Electrolysis 60 min", durationMinutes: 60, customPricingNote: null },
}) }));
vi.mock("@/lib/billing/session-payment-charge", async (actual) => ({ ...(await actual<object>()), runSessionPaymentCharge: async (a: unknown) => { S.charged.push(a); return { ok: false, outcome: "failed", message: "stand-in" }; } }));
vi.mock("@/lib/billing/visit-payments", async (actual) => ({ ...(await actual<object>()), loadVisitLedger: async () => ({ ok: true, ledger: S.ledger }) }));

const { prepareSessionPaymentChargeAction, executeSessionPaymentChargeAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions");
const { getSplitStateAction } = await import("@/app/(app)/visit-payment-actions");
const { SplitVisitPayments } = await import("@/components/split-visit-payments");
const { waitingForInsurer } = await import("@/lib/insurance/waiting");
const { PortalPartPaid } = await import("@/app/portal/PortalPartPaid");
const { loadUnpaidAttention } = await import("@/lib/dashboard/unpaid-attention");
const { loadOwnerClientStatement } = await import("@/lib/finance/owner-client-statement");

const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const fullPrice = () => prepareSessionPaymentChargeAction(form({ session_id: "sess-1", expected_amount_cents: "20000", expected_currency: "usd", final_amount_dollars: "200.00", adjustment_reason: "", internal_note: "" }));
const openBill = (): VisitLedger => ({
  bill: { id: "b1", totalCents: 20000, currency: "usd", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-12-24T00:00:00Z" }, cards: [], externals: [], refunds: [], studioLive: true, cardAssumesLive: true,
});
let root: Root | null = null; let host: HTMLElement | null = null;

beforeEach(() => {
  Object.assign(S, { cover: "insured", splitSwitch: false, inserted: [], charged: [], attempt: { amount_cents: 20000, visit_bill_id: null }, ledger: openBill(), useRows: false, portalRows: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
});
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; vi.unstubAllEnvs(); vi.useRealTimers(); });

const UNREADABLE: Cover[] = ["unreadable", "throws"];
const NO_INSURANCE: Cover[] = ["none", "not_installed"];

describe("the card form's full price, from checkout or the chart page", () => {
  it("is not prepared as a charge on an insured visit", async () => {
    expect((await fullPrice()).ok).toBe(false);
    expect(S.inserted).toEqual([]);
  });
  it.each(UNREADABLE)("is not prepared when the insurance answer is %s", async (cover) => {
    S.cover = cover;
    expect((await fullPrice()).ok).toBe(false);
    expect(S.inserted).toEqual([]);
  });
  it.each(NO_INSURANCE)("works as before when the insurance answer is %s", async (cover) => {
    S.cover = cover;
    expect(await fullPrice()).toEqual({ ok: true, attemptId: "att" });
    expect(S.inserted.map((r) => r.amount_cents)).toEqual([20000]);
  });
});

describe("a charge for the full price that was prepared before the insurance was recorded", () => {
  const run = () => executeSessionPaymentChargeAction(form({ attempt_id: "att", confirm_charge: "true", client_id: "c", session_id: "sess-1", expected_currency: "usd" }));
  it.each<Cover>(["insured", ...UNREADABLE])("does not reach the saved card when the insurance answer is %s", async (cover) => {
    S.cover = cover;
    expect((await run()).ok).toBe(false);
    expect(S.charged).toEqual([]);
  });
  it("leaves the client's part, taken on the visit's bill, alone", async () => {
    S.attempt = { amount_cents: 3000, visit_bill_id: "b1" };
    await run();
    expect(S.charged).toHaveLength(1);
  });
  it.each(NO_INSURANCE)("still runs when the insurance answer is %s", async (cover) => {
    S.cover = cover;
    await run();
    expect(S.charged).toHaveLength(1);
  });
});

describe("the amount filled in for a payment in parts", () => {
  async function filledIn() {
    const got = await getSplitStateAction(VISIT) as { enabled: boolean; state: never; insurance?: { copayCents: number | null } | null };
    if (!got.state) return "nothing offered";
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: VISIT, currency: "usd", country: "US", state: got.state, insurance: got.insurance ?? null, onChanged: () => {} })));
    return host.querySelector<HTMLInputElement>("#split-add-payment input[inputmode=decimal]")?.value ?? "nothing offered";
  }
  it("is the copay on an insured visit", async () => expect(await filledIn()).toBe("30.00"));
  it.each(UNREADABLE)("is never the full price when the insurance answer is %s", async (cover) => {
    Object.assign(S, { cover, splitSwitch: true });
    expect(["", "nothing offered"]).toContain(await filledIn());
  });
  it.each(NO_INSURANCE)("stays the open balance when the insurance answer is %s", async (cover) => {
    Object.assign(S, { cover, splitSwitch: true });
    expect(await filledIn()).toBe("200.00");
  });
});

describe("the list of visits that wait for an insurer", () => {
  const read = () => waitingForInsurer({ rpc }, "s1", [VISIT]);
  it("names a waiting visit", async () => expect([...(await read())!]).toEqual([VISIT]));
  it.each(UNREADABLE)("is null, not empty, when the answer is %s", async (cover) => { S.cover = cover; expect(await read()).toBeNull(); });
  it.each(NO_INSURANCE)("is empty when the answer is %s", async (cover) => { S.cover = cover; expect([...(await read())!]).toEqual([]); });
});

describe("the client portal", () => {
  const portal = async () => renderToStaticMarkup(await PortalPartPaid({ studioId: "s1", clientId: "c", timezone: "America/Toronto" }));
  beforeEach(() => { S.portalRows = [{ appointment_id: VISIT, starts_at: "2026-03-21T02:30:00Z", service_name: "Electrolysis 60 min", currency: "usd", amounts_known: true, total_cents: 20000, owed_cents: 17000, returned_cents: 0, unconfirmed_cents: 0 }]; });
  it("shows no balance while the insurer has not answered", async () => expect(await portal()).toBe(""));
  it.each(UNREADABLE)("shows no amount and says the balance could not be checked when the answer is %s", async (cover) => {
    S.cover = cover;
    const html = await portal();
    expect(html).not.toContain("$");
    expect(html).toContain("couldn’t check your visit balances");
  });
  it.each(NO_INSURANCE)("shows the client's own balance when the answer is %s", async (cover) => { S.cover = cover; expect(await portal()).toContain("$170.00"); });
});

describe("what the studio puts to the client", () => {
  const visit = PART_PAID_SCENARIOS.find((s) => s.name === "$50 cash against a $113 bill")!;
  beforeEach(() => {
    vi.useFakeTimers({ now: SCENARIO_NOW, toFake: ["Date"] });
    S.useRows = true;
    S.rowsDb.rows = scenarioRows(visit) as Rows as never;
  });
  const unpaid = () => loadUnpaidAttention({ studioId: STUDIO.id, studioTimezone: STUDIO.timezone, viewerIsOwner: true, now: SCENARIO_NOW, windowDays: null });
  const due = async () => {
    const r = await loadOwnerClientStatement({ practitioner: { id: "p", role: "owner" } as never, studio: { ...STUDIO, name: "Synthetic" } as never, clientId: CLIENT_ID, monthParam: undefined, viewParam: "history", now: SCENARIO_NOW });
    return r.ok && r.document.balanceDue.kind === "established" ? r.document.balanceDue.cents : "no amount";
  };
  it("the unpaid list leaves the visit out while the insurer has not answered", async () => expect(await unpaid()).toMatchObject({ ok: true, items: [] }));
  it.each(UNREADABLE)("the unpaid list says it could not be loaded when the answer is %s", async (cover) => { S.cover = cover; expect(await unpaid()).toMatchObject({ ok: false }); });
  it("the unpaid list keeps an ordinary visit", async () => { S.cover = "none"; expect(await unpaid()).toMatchObject({ ok: true, items: [{ balance: { outstandingCents: 6300 } }] }); });
  it("the client's statement does not ask for the insurer's part", async () => expect(await due()).not.toBe(6300));
  it.each(UNREADABLE)("the client's statement asks for nothing when the answer is %s", async (cover) => { S.cover = cover; expect(await due()).toBe("no amount"); });
  it("the client's statement asks for an ordinary balance", async () => { S.cover = "none"; expect(await due()).toBe(6300); });
});
