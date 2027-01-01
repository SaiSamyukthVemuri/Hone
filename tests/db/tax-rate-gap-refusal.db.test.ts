// A visit whose service names a tax that was not in force on the visit date cannot be paid until the owner picks the right tax.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { form, signedIn } from "./helpers/signed-in-actions";
import { useTaxPilot } from "./helpers/tax-pilot";
import { TAX_NOT_IN_FORCE_MESSAGE, TAX_REPLACED_MESSAGE } from "@/lib/billing/tax/refusal-messages";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: async () => (await import("./helpers/signed-in-actions")).userClient() }));
vi.mock("@/lib/supabase/admin-server", async () => ({ createAdminClient: (await import("./helpers/signed-in-actions")).serviceClient }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<object>()), getCurrentPractitionerWithStudio: (await import("./helpers/signed-in-actions")).currentPractitioner }));
const stripe = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/stripe/server", async (orig) => ({ ...(await orig<object>()), inferStripeLivemode: () => false, getStripe: () => { stripe.calls += 1; throw new Error("Stripe must not be called"); } }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Visit = PaymentScenario & { serviceId: string; sessionId: string };
const created: string[] = [];
let restore: () => Promise<void>;
let splitMode: string;
beforeAll(async () => {
  restore = await useTaxPilot();
  splitMode = (await adminQuery(`select mode from public.platform_rollouts where key = 'split_payments'`)).rows[0].mode;
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments'`);
});
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await adminQuery(`update public.platform_rollouts set mode = $1 where key = 'split_payments'`, [splitMode]);
  await restore();
  await closePool();
});
const own = (s: Visit, sql: string, p: unknown[]): Promise<Row> =>
  asUser(s.practitionerUserId, (async (q: (t: string, p: unknown[]) => Promise<{ rows: Row[] }>) => (await q(sql, p)).rows[0]) as never) as Promise<Row>;
const day = async (ago: number) => (await adminQuery(`select to_char((now() at time zone 'America/Toronto')::date - $1::int, 'YYYY-MM-DD') d`, [ago])).rows[0].d as string;

async function studio(collect = true, firstTaxFrom = "2020-01-01"): Promise<{ s: Visit; old: string }> {
  const s = (await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 8000 } })) as Visit;
  created.push(s.studioId);
  Object.assign(signedIn, { userId: s.practitionerUserId, studioId: s.studioId });
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  for (const key of ["studio_taxes", "split_payments"]) await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($2, $1) on conflict do nothing`, [s.studioId, key]);
  await adminQuery(`update public.appointments set starts_at = now() - interval '2 days', ends_at = now() - interval '47 hours' where id = $1`, [s.appointmentId]);
  await own(s, `select * from public.set_studio_tax_settings($1,0,'123456789RT0001','2020-01-01'::date)`, [s.studioId]);
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,'support@example.test')`, [s.studioId, randomUUID()]);
  const old = await addTax(s, "HST", 13000, firstTaxFrom);
  await choose(s, old);
  if (collect) expect((await own(s, `select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).result).toBe("on");
  return { s, old };
}
const addTax = async (s: Visit, label: string, rate: number, from: string) =>
  (await own(s, `select * from public.create_studio_tax($1,$2,$3,$4::date,true)`, [s.studioId, label, rate, from])).studio_tax_id as string;
async function choose(s: Visit, tax: string | null) {
  const r = await own(s, `select * from public.set_studio_tax_service_choice($1,$2,$3,$4,$5)`, [s.studioId, s.serviceId, tax ? "named_tax" : "exempt", tax, tax ? "exclusive" : null]);
  expect(r.result).toBe("saved");
}
async function changeRate(s: Visit) {
  const next = await addTax(s, "HST new", 15000, await day(0));
  await choose(s, next);
  return next;
}

const settle = async (s: Visit, over: Record<string, string> = {}): Promise<Row> =>
  (await import("@/app/(app)/appointment-settlement-actions")).recordAppointmentSettlementAction(form({ appointment_id: s.appointmentId, method: "paid_cash", amount_cents: "8000", ...over }));
const correct = async (s: Visit, settlementId: string, method: string): Promise<Row> =>
  (await import("@/app/(app)/appointment-settlement-actions")).supersedeAppointmentSettlementAction(form({ settlement_id: settlementId, appointment_id: s.appointmentId, method, amount_cents: "9040", reason: "Typed the wrong method" }));
const card = async (s: Visit): Promise<Row> =>
  (await import("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions")).prepareSessionPaymentChargeAction(form({ session_id: s.sessionId, expected_amount_cents: "8000", expected_currency: "cad", final_amount_dollars: "80.00" }));
const split = async () => import("@/app/(app)/visit-payment-actions");
const startSplit = async (s: Visit): Promise<Row> => (await split()).startSplitBillAction(form({ appointment_id: s.appointmentId, reference_fee_cents: "8000" }));
const splitCash = async (s: Visit, dollars: string): Promise<Row> =>
  (await split()).recordExternalPaymentAction(form({ appointment_id: s.appointmentId, method: "paid_cash", amount_dollars: dollars, submission_id: randomUUID() }));
const splitCard = async (s: Visit, dollars: string): Promise<Row> =>
  (await split()).prepareSplitCardPaymentAction(form({ appointment_id: s.appointmentId, amount_dollars: dollars, submission_id: randomUUID(), expected_currency: "cad" }));
const money = async (s: Visit) => (await adminQuery(
  `select (select count(*)::int from public.payment_charge_attempts where studio_id = $1) as attempts,
          (select count(*)::int from public.appointment_settlements where studio_id = $1) as settlements,
          (select count(*)::int from public.visit_bills where studio_id = $1) as bills`, [s.studioId])).rows[0];
const NOTHING = { attempts: 0, settlements: 0, bills: 0 };
const attempt = async (s: Visit) => (await adminQuery(`select amount_cents, tax_cents from public.payment_charge_attempts where studio_id = $1`, [s.studioId])).rows[0];
const live = async (s: Visit) => (await adminQuery(`select id, method, amount_cents, subtotal_cents, tax_cents from public.appointment_settlements where studio_id = $1 and superseded_at is null`, [s.studioId])).rows[0];

describe("a visit from before the service's new tax started", () => {
  it.each([
    ["card", card, (r: Row) => r.error],
    ["cash", (s: Visit) => settle(s), (r: Row) => r.message],
    ["e-transfer", (s: Visit) => settle(s, { method: "paid_e_transfer" }), (r: Row) => r.message],
    ["other payment", (s: Visit) => settle(s, { method: "paid_other_external" }), (r: Row) => r.message],
    ["cash at an adjusted fee", (s: Visit) => settle(s, { amount_cents: "7000", reference_fee_cents: "8000", final_fee_cents: "7000", fee_adjustment_reason: "Loyalty price" }), (r: Row) => r.message],
    ["amount still owed", (s: Visit) => settle(s, { method: "still_owes" }), (r: Row) => r.message],
    ["split bill", startSplit, (r: Row) => r.note.message],
  ] as const)("is refused by %s, and nothing is written or sent", async (_name, pay, said) => {
    const { s } = await studio();
    await changeRate(s);
    stripe.calls = 0;
    const r = await pay(s);
    expect(r.ok, JSON.stringify(r)).toBe(false);
    expect(said(r)).toBe(TAX_NOT_IN_FORCE_MESSAGE);
    expect(await money(s)).toEqual(NOTHING);
    expect(stripe.calls).toBe(0);
  });

  it("cannot be corrected into an untaxed payment either, and the first record stays", async () => {
    const { s } = await studio();
    expect(await settle(s, { amount_cents: "9040" })).toMatchObject({ ok: true });
    const first = await live(s);
    await changeRate(s);
    expect(await correct(s, first.id, "paid_e_transfer")).toEqual({ ok: false, code: "tax_unavailable", message: TAX_NOT_IN_FORCE_MESSAGE });
    expect(await live(s)).toEqual(first);
  });

  it("is taxed correctly after the owner follows the message", async () => {
    const { s } = await studio();
    const next = await changeRate(s);
    await choose(s, await addTax(s, "HST", 13000, "2020-01-01"));
    expect(await card(s)).toMatchObject({ ok: true });
    expect(await attempt(s)).toEqual({ amount_cents: 9040, tax_cents: 1040 });
    await choose(s, next);
  });

  it("is paid without tax once the owner says no tax applies", async () => {
    const { s } = await studio();
    await changeRate(s);
    await choose(s, null);
    expect(await settle(s)).toMatchObject({ ok: true });
    expect(await live(s)).toMatchObject({ amount_cents: 8000, subtotal_cents: 8000, tax_cents: 0 });
  });

  it("can still have its fee waived", async () => {
    const { s } = await studio();
    await changeRate(s);
    const { waiveAppointmentFeeAction } = await import("@/app/(app)/appointment-settlement-actions");
    expect(await waiveAppointmentFeeAction(form({ appointment_id: s.appointmentId, amount_cents: "8000" }))).toMatchObject({ ok: true });
  });

  it("a bill opened while the tax was in force keeps its tax, and its parts are still taken", async () => {
    const { s } = await studio();
    expect(await startSplit(s)).toMatchObject({ ok: true, state: { ledger: { bill: { totalCents: 9040 } } } });
    await changeRate(s);
    expect(await startSplit(s)).toMatchObject({ code: "exists" });
    expect(await splitCash(s, "40.00")).toMatchObject({ ok: true });
    expect(await splitCard(s, "50.40")).toMatchObject({ ok: true, amountCents: 5040 });
  });
});

describe("ending a tax", () => {
  const end = async (taxId: string) => (await import("@/app/(app)/settings/payments/tax-actions")).endStudioTaxAction(form({ studio_tax_id: taxId }));
  const visitToday = (s: Visit) => adminQuery(`update public.appointments set starts_at = now(), ends_at = now() + interval '1 minute' where id = $1`, [s.appointmentId]);

  it("keeps the tax on an unpaid visit from before, by card, cash and split bill", async () => {
    const a = await studio();
    expect(await end(a.old)).toEqual({ ok: true });
    expect(await card(a.s)).toMatchObject({ ok: true });
    expect(await attempt(a.s)).toEqual({ amount_cents: 9040, tax_cents: 1040 });
    const b = await studio();
    expect(await end(b.old)).toEqual({ ok: true });
    expect(await settle(b.s, { amount_cents: "9040" })).toMatchObject({ ok: true });
    expect(await live(b.s)).toMatchObject({ subtotal_cents: 8000, tax_cents: 1040 });
    const c = await studio();
    expect(await end(c.old)).toEqual({ ok: true });
    expect(await startSplit(c.s)).toMatchObject({ ok: true, state: { ledger: { bill: { totalCents: 9040 } } } });
  });

  it("leaves a visit from today untaxed, without changing the service", async () => {
    const { s, old } = await studio();
    await visitToday(s);
    expect(await end(old)).toEqual({ ok: true });
    expect(await settle(s)).toMatchObject({ ok: true });
    expect(await live(s)).toMatchObject({ amount_cents: 8000, tax_cents: 0 });
  });

  it("refuses a visit from today when a new tax started and the service was not switched", async () => {
    const { s, old } = await studio();
    await visitToday(s);
    const next = await addTax(s, "HST new", 15000, await day(0));
    expect(await end(old)).toEqual({ ok: true });
    expect(await settle(s)).toEqual({ ok: false, code: "tax_unavailable", message: TAX_REPLACED_MESSAGE });
    expect(await money(s)).toEqual(NOTHING);
    await choose(s, next);
    expect(await settle(s, { amount_cents: "9200" })).toMatchObject({ ok: true });
    expect(await live(s)).toMatchObject({ subtotal_cents: 8000, tax_cents: 1200 });
  });

  it("leaves a visit from today untaxed while another service's older tax goes on", async () => {
    const { s, old } = await studio();
    await visitToday(s);
    await addTax(s, "Other tax", 5000, "2020-01-01");
    expect(await end(old)).toEqual({ ok: true });
    expect(await settle(s)).toMatchObject({ ok: true });
    expect(await live(s)).toMatchObject({ amount_cents: 8000, tax_cents: 0 });
  });
});

describe("CONTROL: unchanged payments", () => {
  it("a tax in force is added to card and cash as before", async () => {
    const a = await studio();
    expect(await card(a.s)).toMatchObject({ ok: true });
    expect(await attempt(a.s)).toEqual({ amount_cents: 9040, tax_cents: 1040 });
    const b = await studio();
    expect(await settle(b.s, { amount_cents: "9040" })).toMatchObject({ ok: true });
    expect(await live(b.s)).toMatchObject({ amount_cents: 9040, subtotal_cents: 8000, tax_cents: 1040 });
  });

  it("a service with no tax is paid at its price by card, cash and split bill", async () => {
    const a = await studio();
    await choose(a.s, null);
    expect(await card(a.s)).toMatchObject({ ok: true });
    expect(await attempt(a.s)).toEqual({ amount_cents: 8000, tax_cents: 0 });
    const b = await studio();
    await choose(b.s, null);
    expect(await settle(b.s)).toMatchObject({ ok: true });
    const c = await studio();
    await choose(c.s, null);
    expect(await startSplit(c.s)).toMatchObject({ ok: true, state: { ledger: { bill: { totalCents: 8000 } } } });
  });

  it("a visit from before the studio's first tax started is paid at its price by card, cash and split bill", async () => {
    const firstTax = async () => (await studio(true, await day(0))).s;
    const a = await firstTax();
    expect(await card(a)).toMatchObject({ ok: true });
    expect(await attempt(a)).toEqual({ amount_cents: 8000, tax_cents: 0 });
    const b = await firstTax();
    expect(await settle(b)).toMatchObject({ ok: true });
    expect(await live(b)).toMatchObject({ amount_cents: 8000, subtotal_cents: 8000, tax_cents: 0 });
    const c = await firstTax();
    expect(await startSplit(c)).toMatchObject({ ok: true, state: { ledger: { bill: { totalCents: 8000 } } } });
  });

  it("a studio that does not collect tax is paid at the price, even with a tax that had not started", async () => {
    const a = await studio(false);
    await changeRate(a.s);
    expect(await card(a.s)).toMatchObject({ ok: true });
    expect(await attempt(a.s)).toEqual({ amount_cents: 8000, tax_cents: null });
    const b = await studio(false);
    await changeRate(b.s);
    expect(await settle(b.s)).toMatchObject({ ok: true });
    expect(await live(b.s)).toMatchObject({ amount_cents: 8000, tax_cents: null });
    const c = await studio(false);
    await changeRate(c.s);
    expect(await startSplit(c.s)).toMatchObject({ ok: true, state: { ledger: { bill: { totalCents: 8000 } } } });
  });
});
