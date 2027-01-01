import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { computeRefundReversal, type SaleTax } from "@/lib/billing/tax/engine";
import { priceReductionBreakdown } from "@/lib/billing/tax/refund-breakdown";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

import { useTaxPilot } from "./helpers/tax-pilot";

let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
const ACTOR = randomUUID();
const EMAIL = "support@example.test";
const REG = "123456789RT0001";
const created: string[] = [];
type Visit = PaymentScenario & { serviceId: string; sessionId: string };
// Rows from pg are untyped; the assertions below pin their shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;

async function visit(price = 8000): Promise<Visit> {
  const s = (await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: price },
  })) as Visit;
  created.push(s.studioId);
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  for (const key of ["split_payments", "studio_taxes"]) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1, $2) on conflict do nothing`, [key, s.studioId]);
  }
  await adminQuery(`update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1`, [s.appointmentId]);
  return s;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key in ('split_payments', 'studio_taxes') and studio_id = any($1::uuid[])`, [created])
    .catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const asOwner = <T,>(s: Visit, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;

async function taxed(s: Visit, rate = 10000): Promise<Row> {
  await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,$3)`,
    [s.studioId, ACTOR, EMAIL]);
  const tax = await asOwner(s, (q) => q(`select * from public.create_studio_tax($1,'HST',$2,'2027-01-01'::date,true)`, [s.studioId, rate]))
    .then((r) => r.rows[0].studio_tax_id as string);
  const chose = await asOwner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax]));
  expect(chose.rows[0].result).toBe("saved");
  expect((await asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId]))).rows[0].result).toBe("on");
  const bill = await asOwner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  expect(bill.rows[0].result).toBe("created");
  return liveBill(s);
}

const liveBill = (s: Visit) =>
  adminQuery(`select * from public.visit_bills where studio_id = $1 and appointment_id = $2 and superseded_at is null`, [s.studioId, s.appointmentId])
    .then((r) => r.rows[0] as Row);
const split = (b: Row) => ({ total: b.total_cents, subtotal: b.subtotal_cents, tax: b.tax_cents });
const pay = (s: Visit, cents: number) =>
  asOwner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,'paid_cash',$3,$4,null)`, [s.studioId, s.appointmentId, cents, randomUUID()]))
    .then((r) => r.rows[0].payment_id as string);
let seq = 0;
const tok = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().slice(0, 6)}`;
const card = (s: Visit, cents: number) =>
  adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad','succeeded',true,'acct_synthetic_live',
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $7,$8,now()
     returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, `pi_test_${tok()}`, `ch_test_${tok()}`],
  ).then((r) => r.rows[0].id as string);
const refund = (s: Visit, target: { attempt?: string; external?: string }, cents: number, kind: "price_reduction" | "payment_reversal") =>
  asOwner(s, (q) =>
    q(`select * from public.request_payment_refund($1,$2,$3,$4,$5,$6,'synthetic refund',$7)`,
      [s.studioId, s.appointmentId, target.attempt ?? null, target.external ?? null, cents, kind, randomUUID()]),
  ).then((r) => r.rows[0] as Row);
const reversed = (id: string) => adminQuery(`select reversed_tax_cents from public.payment_refunds where id = $1`, [id]).then((r) => r.rows[0].reversed_tax_cents as number | null);
const fail = (id: string) => adminQuery(`select * from public.finish_payment_refund($1,'failed',null,'failed','card_declined','Declined',null)`, [id]).then((r) => r.rows[0] as Row);
const linesOf = (s: Visit) =>
  adminQuery(`select l.sale_id, l.tax_cents, l.taxable_cents from public.sale_tax_lines l where l.studio_id = $1 and l.sale_kind = 'visit_bill'`, [s.studioId]).then((r) => r.rows);
const sale = (total: number, tax: number): SaleTax => ({
  pricingMode: "exclusive", referenceCents: total - tax, discountCents: 0, subtotalCents: total - tax, taxCents: tax, totalCents: total,
  lines: [{ studioTaxId: "t", name: "HST", rateMilliPct: 0, registrationNumber: null, taxableCents: total - tax, taxCents: tax }],
});

describe("0461 a price reduction of a taxed bill reverses its share of the tax", () => {
  it("$11 off an $88 bill leaves $70 + $7 = $77 and records $1 reversed; the sale's tax line is untouched", async () => {
    const s = await visit();
    const first = await taxed(s);
    expect(split(first)).toEqual({ total: 8800, subtotal: 8000, tax: 800 });
    const cash = await pay(s, 8800);
    const r = await refund(s, { external: cash }, 1100, "price_reduction");
    expect(r.result).toBe("requested");
    const now = await liveBill(s);
    expect(split(now)).toEqual({ total: 7700, subtotal: 7000, tax: 700 });
    expect({ settings: now.tax_settings_id, date: String(now.tax_date) }).toEqual({ settings: first.tax_settings_id, date: String(first.tax_date) });
    expect(await reversed(r.refund_id)).toBe(100);
    expect(await linesOf(s)).toEqual([{ sale_id: first.id, tax_cents: 800, taxable_cents: 8000 }]);
  });

  it("repeated partial reductions follow the running totals exactly as the checkout engine does, and end on the recorded tax", async () => {
    const s = await visit(1000);
    await taxed(s, 13000);
    const cash = await pay(s, 1130);
    let refunded = 0;
    let taken = 0;
    for (const step of [333, 333, 1, 332, 131]) {
      const want = computeRefundReversal({ sale: sale(1130, 130), refundCents: step, priorRefundedCents: refunded, priorReversedLineTaxCents: [taken] });
      if (!want.ok) throw new Error(want.error);
      const r = await refund(s, { external: cash }, step, "price_reduction");
      expect(r.result, `step ${step}`).toBe("requested");
      expect(await reversed(r.refund_id), `step ${step} after ${refunded}`).toBe(want.value.taxCents);
      refunded += step;
      taken += want.value.taxCents;
      expect(split(await liveBill(s))).toEqual({ total: 1130 - refunded, subtotal: 1000 - (refunded - taken), tax: 130 - taken });
    }
    expect(taken).toBe(130);
    expect(split(await liveBill(s))).toEqual({ total: 0, subtotal: 0, tax: 0 });
  });

  it("a full reduction at once reverses exactly the recorded tax", async () => {
    const s = await visit(1000);
    await taxed(s, 9975);
    const cash = await pay(s, 1100);
    const r = await refund(s, { external: cash }, 1100, "price_reduction");
    expect(await reversed(r.refund_id)).toBe(100);
    expect(split(await liveBill(s))).toEqual({ total: 0, subtotal: 0, tax: 0 });
  });

  it("a payment reversal leaves the price and its tax unchanged and reverses no tax", async () => {
    const s = await visit();
    const first = await taxed(s);
    const cash = await pay(s, 8800);
    const r = await refund(s, { external: cash }, 1100, "payment_reversal");
    expect(r.result).toBe("requested");
    expect(await reversed(r.refund_id)).toBeNull();
    const now = await liveBill(s);
    expect(now.id).toBe(first.id);
    expect(split(now)).toEqual({ total: 8800, subtotal: 8000, tax: 800 });
    expect(await linesOf(s)).toEqual([{ sale_id: first.id, tax_cents: 800, taxable_cents: 8000 }]);
  });
});

describe("0461 a failed card refund restores the bill and its tax split exactly", () => {
  it("$88 reduced by $11 on the card, then the refund fails: the bill is $80 + $8 again, and a retry reverses $1 again", async () => {
    const s = await visit();
    await taxed(s);
    const a = await card(s, 8800);
    const r = await refund(s, { attempt: a }, 1100, "price_reduction");
    expect(r).toMatchObject({ result: "requested", status: "pending_stripe" });
    expect(split(await liveBill(s))).toEqual({ total: 7700, subtotal: 7000, tax: 700 });
    expect((await fail(r.refund_id)).result).toBe("failed");
    expect(split(await liveBill(s))).toEqual({ total: 8800, subtotal: 8000, tax: 800 });
    const again = await refund(s, { attempt: a }, 1100, "price_reduction");
    expect(again.result).toBe("requested");
    expect(await reversed(again.refund_id)).toBe(100);
    expect(split(await liveBill(s))).toEqual({ total: 7700, subtotal: 7000, tax: 700 });
  });

  it("restored sale tax can be returned on cash collected against a zero-tax bill version", async () => {
    const s = await visit(1000);
    await taxed(s, 100);
    const first = await pay(s, 451);
    const attempt = await card(s, 50);
    await refund(s, { external: first }, 451, "price_reduction");
    const pending = await refund(s, { attempt }, 50, "price_reduction");
    const second = await pay(s, 450);
    expect((await fail(pending.refund_id)).result).toBe("failed");
    const last = await refund(s, { external: second }, 450, "price_reduction");
    expect(await reversed(last.refund_id)).toBe(1);
    const { rows } = await adminQuery(
      `select b.total_cents, b.tax_cents, sale.tax_cents as original_tax
       from public.visit_external_payments p join public.visit_bills b on b.id = p.bill_id
       join public.visit_bills sale on sale.studio_id = b.studio_id and sale.appointment_id = b.appointment_id
         and sale.supersedes_id is null where p.id = $1`, [second]);
    expect(rows).toEqual([{ total_cents: 500, tax_cents: 0, original_tax: 1 }]);
  });

  it("a failure out of order never takes a step below zero, and the visit still ends on exactly the recorded tax", async () => {
    const s = await visit(1000);
    await taxed(s, 5000);
    const a = await card(s, 525);
    const cash = await pay(s, 525);
    const first = await refund(s, { attempt: a }, 6, "price_reduction");
    expect(await reversed(first.refund_id)).toBe(0);
    const second = await refund(s, { external: cash }, 6, "price_reduction");
    expect(await reversed(second.refund_id)).toBe(1);
    await fail(first.refund_id);
    expect(split(await liveBill(s))).toEqual({ total: 1044, subtotal: 995, tax: 49 });
    const third = await refund(s, { external: cash }, 1, "price_reduction");
    expect(third.result).toBe("requested");
    expect(await reversed(third.refund_id)).toBe(0);
    expect(split(await liveBill(s))).toEqual({ total: 1043, subtotal: 994, tax: 49 });
    await refund(s, { external: cash }, 518, "price_reduction");
    await refund(s, { attempt: a }, 525, "price_reduction");
    expect(split(await liveBill(s))).toEqual({ total: 0, subtotal: 0, tax: 0 });
    const sum = await adminQuery(
      `select sum(reversed_tax_cents)::int as n from public.payment_refunds where appointment_id = $1 and status <> 'failed'`, [s.appointmentId]);
    expect(sum.rows[0].n).toBe(50);
  });
});

describe("0461 the form's preview reverses exactly the tax the database reverses", () => {
  it("after repeated out-of-order card-refund failures, every reduction's preview matches the database, including the clamp", async () => {
    const s = await visit(1000);
    await taxed(s, 13000);
    const a = await card(s, 565);
    const cash = await pay(s, 565);
    const reduce = async (target: { attempt?: string; external?: string }, cents: number) => {
      const before = await liveBill(s);
      const preview = priceReductionBreakdown(
        { saleTotalCents: 1130, saleTaxCents: 130, liveTotalCents: before.total_cents, liveTaxCents: before.tax_cents, label: "HST" }, cents);
      const r = await refund(s, target, cents, "price_reduction");
      expect(r.result).toBe("requested");
      expect(preview, `${cents} off ${before.total_cents}`).not.toBeNull();
      expect(await reversed(r.refund_id)).toBe(preview!.taxCents);
      expect(split(await liveBill(s))).toEqual({
        total: preview!.after.totalCents, subtotal: preview!.after.subtotalCents, tax: preview!.after.taxCents,
      });
      return r;
    };
    for (const cents of [5, 5, 9, 5]) {
      const pending = await reduce({ attempt: a }, cents);
      await reduce({ external: cash }, 4);
      expect((await fail(pending.refund_id)).result).toBe("failed");
    }
    expect(split(await liveBill(s))).toEqual({ total: 1114, subtotal: 984, tax: 130 });
    const clamped = await reduce({ external: cash }, 1);
    expect(await reversed(clamped.refund_id)).toBe(1);
    expect(split(await liveBill(s))).toEqual({ total: 1113, subtotal: 984, tax: 129 });
    await reduce({ external: cash }, 565 - 17);
    await reduce({ attempt: a }, 565);
    expect(split(await liveBill(s))).toEqual({ total: 0, subtotal: 0, tax: 0 });
    const sum = await adminQuery(
      `select sum(reversed_tax_cents)::int as n from public.payment_refunds where appointment_id = $1 and status <> 'failed'`, [s.appointmentId]);
    expect(sum.rows[0].n).toBe(130);
  });
});

describe("0461 tax is added on top for this release", () => {
  it("tax-included pricing cannot be set up, by the command or by a direct write", async () => {
    const s = await visit();
    await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
    const tax = await asOwner(s, (q) => q(`select * from public.create_studio_tax($1,'HST',10000,'2027-01-01'::date,true)`, [s.studioId]))
      .then((r) => r.rows[0].studio_tax_id as string);
    const r = await asOwner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'inclusive')`, [s.studioId, s.serviceId, tax]));
    expect(r.rows[0].result).not.toBe("saved");
    await expect(adminQuery(
      `insert into public.studio_tax_services (studio_id, service_id, choice, studio_tax_id, pricing_mode, set_by_practitioner_id, set_at)
       values ($1,$2,'named_tax',$3,'inclusive',$4,now())`, [s.studioId, s.serviceId, tax, s.practitionerId],
    )).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0461 who can call the new helper", () => {
  it("no client role can execute visit_bill_reduction_tax", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      const r = await asRole(role, (q) => q(`select has_function_privilege('public.visit_bill_reduction_tax(uuid,integer)', 'execute') as ok`));
      expect(r.rows[0].ok, role).toBe(false);
    }
  });
});
