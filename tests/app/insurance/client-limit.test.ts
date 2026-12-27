// OPS's review of b013f2a2e0, ways 2 and 3: the server, not the page, holds an insured visit to the client's part, when a payment is prepared and when it runs.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LedgerCard, LedgerExternal, VisitLedger } from "@/lib/billing/visit-payments-core";
import { OVER_CLIENT_PART_ERROR } from "@/lib/insurance/visit-insurance";

const VISIT = "22222222-2222-4222-8222-222222222222", FORM = "33333333-3333-4333-8333-333333333333";
type Row = Record<string, unknown>;
const S = vi.hoisted(() => ({
  copay: 3000 as number | null, insured: true, waiting: true, claims: [] as Record<string, unknown>[], money: [] as Record<string, unknown>[], fail: "", owes: null as number | null, paidBefore: null as number | null,
  taxed: false, attempt: {} as Record<string, unknown>, inserted: [] as Record<string, unknown>[], charged: 0, recorded: [] as Record<string, unknown>[], earlierForm: false, ledger: null as unknown,
}));
const rpc = async (name: string, args: Row = {}) => {
  if (S.fail === name) return { data: null, error: { code: "57014" } };
  if (name === "platform_rollout_enabled_for") return { data: args.p_key === "split_payments", error: null };
  if (name === "studio_tax_active") return { data: S.taxed, error: null };
  if (name === "appointment_sale_tax_rate") return { data: [{ result: "assessed", label: "HST", rate_milli_pct: 13000 }], error: null };
  if (name === "create_taxed_session_charge_attempt") { S.inserted.push(args); return { data: [{ result: "created", attempt_id: "att" }], error: null }; }
  if (name === "insurance_visit_copay") return { data: [{ covered: S.insured, copay_cents: S.copay }], error: null };
  if (name === "insurance_waiting_visits") return { data: S.waiting ? args.p_appointment_ids : [], error: null };
  if (name === "insurance_visit_money") return { data: S.money, error: null };
  if (name === "correct_visit_payment") { S.recorded.push(args); return { data: [{ result: "corrected", payment_id: "x9", source: "visit_external_payment" }], error: null }; }
  if (name === "record_visit_external_payment") { S.recorded.push(args); return { data: [{ result: S.earlierForm ? "already_recorded" : "recorded", payment_id: "x9" }], error: null }; }
  return { data: null, error: { code: "unexpected", message: name } };
};
const from = (table: string) => {
  const q: Row = {};
  let bySubmission = false;
  for (const k of ["select", "is", "in", "not", "order", "limit", "neq"]) q[k] = () => q;
  q.eq = (c: string) => { bySubmission ||= c === "submission_id"; return q; };
  q.maybeSingle = async () => ({ data: table === "sessions" ? { id: "sess-1" } : table === "payment_charge_attempts" && !bySubmission ? { id: "att", session_id: "sess-1", appointment_id: VISIT, currency: "usd", status: "ready", ...S.attempt } : null, error: null });
  q.insert = (row: Row) => { S.inserted.push(row); return { select: () => ({ single: async () => ({ data: { id: "att" }, error: null }) }) }; };
  q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: S.fail === table ? null : table === "insurance_claims" ? S.claims : table === "visit_external_payments" && S.earlierForm ? [{ id: "x9" }] : table === "sessions" ? [{ id: "sess-1" }] : [], error: S.fail === table ? { code: "57014" } : null }).then(done);
  return q;
};
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: async () => {} }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from, rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from, rpc }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", role: "owner", active: true }, studio: { id: "s1", timezone: "America/Toronto" } }) }));
vi.mock("@/lib/billing/prepared-charge-expiry", () => ({ expireStalePreparedCharges: async () => ({ ok: true, expired: 0 }) }));
vi.mock("@/lib/billing/appointment-card-guard", async (actual) => ({ ...(await actual<object>()), checkAppointmentCardMoney: async () => "clear" }));
vi.mock("@/lib/billing/appointment-settlement", async (actual) => ({ ...(await actual<object>()), getAppointmentSettlements: async () => ({ ok: S.fail !== "settlements", byAppointmentId: new Map(
  S.owes !== null ? [[VISIT, { method: "still_owes", amountCents: S.owes }]] : S.paidBefore !== null ? [[VISIT, { method: "paid_cash", amountCents: S.paidBefore }]] : []) }) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "US", currency: "usd" } }) }));
vi.mock("@/lib/billing/session-payment-eligibility", () => ({ getSessionPaymentEligibility: async () => ({
  eligible: true, appointment: { id: VISIT, status: "completed", startsAt: null }, client: { id: "c", name: "Uma Sample" }, card: { id: "card" }, cardAuthorization: { signatureId: "sig" },
  stripeAccountId: "acct_test", stripeCustomerId: "cus_test", stripePaymentMethodId: "pm_test", existingAttempts: [], jurisdiction: { country: "US", currency: "usd" },
}) }));
vi.mock("@/lib/billing/authoritative-session-payment", async (actual) => ({ ...(await actual<object>()), getAuthoritativeSessionPaymentAmount: async () => ({
  ok: true, appointmentId: VISIT, result: { kind: "resolved", amountCents: 10000, source: "service_price", serviceName: "Electrolysis", durationMinutes: 30, customPricingNote: null },
}) }));
vi.mock("@/lib/billing/session-payment-charge", async (actual) => ({ ...(await actual<object>()), runSessionPaymentCharge: async () => { S.charged += 1; return { ok: false, outcome: "failed", message: "stand-in" }; } }));
vi.mock("@/lib/billing/visit-payments", async (actual) => ({ ...(await actual<object>()), loadVisitLedger: async () => (S.fail === "ledger" ? { ok: false } : { ok: true, ledger: S.ledger }) }));

const { prepareSessionPaymentChargeAction, executeSessionPaymentChargeAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions");
const { correctPaymentAction, prepareSplitCardPaymentAction, recordExternalPaymentAction, runSplitCardPaymentAction } = await import("@/app/(app)/visit-payment-actions");

const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const claim = (status: string, client_minor: number | null) => ({ appointment_id: VISIT, status, charge_minor: 10000, client_minor });
const cash = (amountCents: number, x: Partial<LedgerExternal> = {}): LedgerExternal => ({ kind: "external", id: `x${amountCents}`, method: "paid_cash", amountCents, state: "confirmed", at: "2026-12-24T00:00:00Z", note: null, ...x });
const card = (amountCents: number, status = "succeeded"): LedgerCard => ({ kind: "card", id: `k${amountCents}`, amountCents, status, at: "2026-12-24T00:00:00Z", platformFeeCents: null });
const bill = (x: Partial<VisitLedger> = {}): VisitLedger => ({
  bill: { id: "b1", totalCents: 10000, currency: "usd", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-12-24T00:00:00Z" }, cards: [], externals: [], refunds: [], studioLive: false, cardAssumesLive: true, ...x,
});
const answered = (share: number, received = 0) => Object.assign(S, { waiting: false, claims: [claim("answered", share)], money: [{ appointment_id: VISIT, total: 10000, received, open: 10000 - received }] });
beforeEach(() => {
  Object.assign(S, { copay: 3000, insured: true, waiting: true, claims: [], money: [], fail: "", owes: null, paidBefore: null, attempt: {}, inserted: [], charged: 0, recorded: [], earlierForm: false, taxed: false, ledger: bill() });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("way 2: a $100 visit reduced to $90 and recorded as still owes", () => {
  const prepare = (dollars: string) => prepareSessionPaymentChargeAction(form({ session_id: "sess-1", expected_amount_cents: "10000", expected_currency: "usd", final_amount_dollars: dollars, adjustment_reason: "Agreed client discount", internal_note: "" }));
  const run = () => executeSessionPaymentChargeAction(form({ attempt_id: "att", confirm_charge: "true", client_id: "c", session_id: "sess-1", expected_currency: "usd" }));
  beforeEach(() => Object.assign(S, { owes: 9000, copay: null }));

  it("does not run a $90 charge that was prepared before the insurance was added", async () => {
    S.attempt = { amount_cents: 9000 };
    expect(await run()).toMatchObject({ ok: false, error: OVER_CLIENT_PART_ERROR });
    expect(S.charged).toBe(0);
  });
  it("does not prepare $90 either, with no share known, a copay of $30 or a share of $20", async () => {
    expect((await prepare("90.00")).ok).toBe(false);
    S.copay = 3000;
    expect((await prepare("90.00")).ok).toBe(false);
    answered(2000);
    expect(await prepare("90.00")).toMatchObject({ ok: false, error: OVER_CLIENT_PART_ERROR });
    expect(S.inserted).toEqual([]);
  });
  it("prepares and runs the client's $20", async () => {
    answered(2000); S.attempt = { amount_cents: 2000 };
    expect((await prepare("20.00")).ok).toBe(true);
    await run();
    expect(S.charged).toBe(1);
  });
  it("runs nothing when the claim or the recorded fee cannot be read", async () => {
    S.attempt = { amount_cents: 2000 };
    for (const fail of ["insurance_waiting_visits", "settlements"]) { S.fail = fail; expect((await run()).ok).toBe(false); }
    expect(S.charged).toBe(0);
  });
  it("counts the tax: $90 recorded as $101.70 is the whole price, and a $30 copay is $30 with its tax", async () => {
    Object.assign(S, { taxed: true, owes: 10170, attempt: { amount_cents: 10170, subtotal_cents: 9000 } });
    expect((await prepare("90.00")).ok).toBe(false);
    expect((await run()).ok).toBe(false);
    S.copay = 3000;
    expect((await prepare("30.00")).ok).toBe(false);
    expect([S.inserted, S.charged]).toEqual([[], 0]);
    expect((await prepare("26.54")).ok).toBe(true);
  });
  it("still runs the $90 without insurance", async () => {
    Object.assign(S, { insured: false, attempt: { amount_cents: 9000 } });
    await run();
    expect(S.charged).toBe(1);
  });
});

describe("way 3: the visit's own bill", () => {
  const fields = (dollars: string) => ({ appointment_id: VISIT, submission_id: FORM, amount_dollars: dollars, expected_currency: "usd" });
  const prepare = (dollars: string) => prepareSplitCardPaymentAction(form(fields(dollars)));
  const record = (dollars: string) => recordExternalPaymentAction(form({ ...fields(dollars), method: "paid_cash" }));
  const run = (cents: number) => { S.attempt = { amount_cents: cents, visit_bill_id: "b1" }; return runSplitCardPaymentAction(form({ appointment_id: VISIT, attempt_id: FORM })); };

  it("refuses the full price, by card or in cash, and takes the copay", async () => {
    for (const r of [await prepare("100.00"), await record("100.00"), await prepare("30.01")]) expect(r).toMatchObject({ ok: false, code: "over_client_part", note: { message: OVER_CLIENT_PART_ERROR } });
    expect([S.inserted, S.recorded]).toEqual([[], []]);
    expect((await prepare("30.00")).ok).toBe(true);
    expect((await record("30.00")).ok).toBe(true);
  });
  it("does not run a full-price payment that was prepared before the insurance was added, but runs the copay", async () => {
    expect(await run(10000)).toMatchObject({ outcome: "failed", message: OVER_CLIENT_PART_ERROR });
    expect(S.charged).toBe(0);
    await run(3000);
    expect(S.charged).toBe(1);
  });
  it.each(["insurance_visit_copay", "insurance_waiting_visits", "settlements", "ledger"])("runs nothing when %s cannot be read", async (fail) => {
    S.fail = fail;
    expect((await run(3000)).outcome).toBe("failed");
    expect(S.charged).toBe(0);
  });
  it.each([
    ["cash", bill({ externals: [cash(3000)] })], ["a transfer not confirmed yet", bill({ externals: [cash(3000, { state: "pending_confirmation" })] })], ["a card", bill({ cards: [card(3000)] })],
    ["a card payment that is still being checked", bill({ cards: [card(3000, "pending_stripe")] })], ["another prepared card", bill({ cards: [card(3000, "ready")] })],
  ])("counts what the client already paid or is paying, against the copay and against the share: %s", async (_, ledger) => {
    S.ledger = ledger;
    expect(await prepare("30.00")).toMatchObject({ ok: false, code: "over_client_part" });
    answered(3000);
    expect(await prepare("30.00")).toMatchObject({ ok: false, code: "over_client_part" });
  });
  it("takes the rest of the share while a transfer for the first half waits to be confirmed", async () => {
    answered(8000);
    S.ledger = bill({ externals: [cash(4000, { state: "pending_confirmation" })] });
    expect((await prepare("40.01")).ok).toBe(false);
    expect((await prepare("40.00")).ok).toBe(true);
  });
  it("runs the client's whole share although the prepared card itself already fills the bill", async () => {
    answered(8000); S.money = [{ appointment_id: VISIT, total: 10000, received: 2000, open: 0 }];
    S.ledger = bill({ externals: [cash(2000, { insurer: true })], cards: [{ ...card(8000, "ready"), id: FORM }] });
    await run(8000);
    expect(S.charged).toBe(1);
  });
  it("never lets a transfer and a card together take the whole price while no copay or share is known", async () => {
    Object.assign(S, { copay: null, ledger: bill({ externals: [cash(5000, { state: "pending_confirmation" })] }) });
    expect((await prepare("50.00")).ok).toBe(false);
    expect((await prepare("49.99")).ok).toBe(true);
  });
  it("counts a payment recorded before the bill was opened", async () => {
    S.paidBefore = 3000;
    expect(await prepare("30.00")).toMatchObject({ ok: false, code: "over_client_part" });
  });
  it("does not count the insurer's payment, a voided or returned one, or a prepared card that expired", async () => {
    S.ledger = bill({ externals: [cash(5000, { insurer: true }), cash(2000, { state: "voided" }), cash(3000)], cards: [{ ...card(1000, "ready"), expired: true }],
      refunds: [{ id: "r", amountCents: 3000, kind: "payment_reversal", status: "succeeded", attemptId: null, externalPaymentId: "x3000", reason: "x", at: "x", platformFeeReturnedCents: null }] });
    expect((await prepare("30.00")).ok).toBe(true);
  });
  it("goes by the share on the claim once the insurer has answered, more or less than the copay", async () => {
    answered(2000);
    expect((await prepare("30.00")).ok).toBe(false);
    expect((await prepare("20.00")).ok).toBe(true);
    answered(10000);
    expect((await prepare("100.00")).ok).toBe(true);
  });
  it("refuses the whole price when neither a copay nor a share is known", async () => {
    S.copay = null;
    expect((await prepare("100.00")).ok).toBe(false);
    expect((await prepare("45.00")).ok).toBe(true);
  });
  it("answers a repeat of a recorded payment as before", async () => {
    Object.assign(S, { earlierForm: true, ledger: bill({ externals: [cash(3000)] }) });
    expect(await record("30.00")).toMatchObject({ ok: true, code: "already_recorded" });
  });
  it("has no limit without insurance", async () => {
    S.insured = false;
    expect((await prepare("100.00")).ok).toBe(true);
    expect((await record("100.00")).ok).toBe(true);
    await run(10000);
    expect(S.charged).toBe(1);
  });
});

describe("a claim closed without the client's share", () => {
  it("leaves the server's limit in place: no more than the copay, by cash or card", async () => {
    Object.assign(S, { waiting: false, claims: [claim("closed", null)], ledger: bill({ externals: [cash(3000)] }) });
    const pay = { appointment_id: VISIT, submission_id: FORM, amount_dollars: "1.00" };
    expect((await prepareSplitCardPaymentAction(form({ ...pay, expected_currency: "usd" }))).ok).toBe(false);
    expect((await recordExternalPaymentAction(form({ ...pay, method: "paid_cash" }))).ok).toBe(false);
    expect([S.inserted, S.recorded]).toEqual([[], []]);
  });
});

describe("a correction of a recorded payment on the bill of an insured visit", () => {
  const PAID = "44444444-4444-4444-8444-444444444444";
  const correct = (dollars: string) => correctPaymentAction(form({ appointment_id: VISIT, payment_id: PAID, submission_id: FORM, method: "paid_cash", reason: "Typed wrong", amount_dollars: dollars }));
  beforeEach(() => { S.ledger = bill({ externals: [cash(1000, { id: PAID }), cash(5000, { insurer: true })] }); });

  it("takes no more than the client's part", async () => {
    expect(await correct("30.01")).toMatchObject({ ok: false, code: "over_client_part" });
    expect(S.recorded).toEqual([]);
    expect(await correct("30.00")).toMatchObject({ ok: true, code: "corrected" });
  });
  it("may always lower a payment, also one that was already over the client's part", async () => {
    S.ledger = bill({ externals: [cash(9000, { id: PAID })] });
    expect((await correct("60.00")).ok).toBe(true);
    expect((await correct("90.01")).ok).toBe(false);
  });
  it("counts the payment made before the balance bill, and holds its correction to the same limit", async () => {
    S.paidBefore = 1000;
    const balance = bill();
    S.ledger = { ...balance, bill: { ...balance.bill!, totalCents: 9000, opening: { id: PAID, method: "paid_cash", amountCents: 1000, at: "2026-12-24T00:00:00Z", taxCents: 0 } } };
    expect((await correct("30.01")).ok).toBe(false);
    expect((await correct("30.00")).ok).toBe(true);
    expect((await prepareSplitCardPaymentAction(form({ appointment_id: VISIT, submission_id: FORM, amount_dollars: "20.01", expected_currency: "usd" }))).ok).toBe(false);
  });
  it.each(["insurance_visit_copay", "ledger"])("changes nothing when %s cannot be read", async (fail) => {
    S.fail = fail;
    expect((await correct("20.00")).ok).toBe(false);
    expect(S.recorded).toEqual([]);
  });
  it("has no limit without insurance", async () => {
    S.insured = false;
    expect((await correct("100.00")).ok).toBe(true);
  });
});
