import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { adminQuery, asRole, asUser, closePool, resolveLocalDbUrl, seedMember, seedStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";

vi.mock("server-only", () => ({}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const FEE = 10000;
const ENSURE = "select * from public.ensure_visit_balance_bill($1,$2,$3,$4)";
const PAY = "select * from public.record_visit_external_payment($1,$2,$3,$4,$5,null)";
const created: string[] = [];
let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key in ('split_payments','studio_taxes') and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

// Split payments stay OFF for every studio here: collecting a balance must not depend on that switch.
async function visit(status: "completed" | "confirmed" = "completed"): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: status, withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: FEE } });
  created.push(s.studioId);
  return s;
}
const owner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const settle = (s: PaymentScenario, cents: number, over: { method?: string; quoted?: number | null; currency?: string } = {}) =>
  adminQuery(
    `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [s.studioId, s.appointmentId, over.method ?? "paid_cash", cents, over.currency ?? "cad", over.quoted === undefined ? FEE : over.quoted, s.practitionerId]).then((r) => r.rows[0].id as string);
const ensure = (s: PaymentScenario, seen: number) => owner(s, (q) => q(ENSURE, [s.studioId, s.appointmentId, seen, true])).then((r) => r.rows[0]);
const pay = (s: PaymentScenario, method: string, cents: number, submission = randomUUID()) => owner(s, (q) => q(PAY, [s.studioId, s.appointmentId, method, cents, submission])).then((r) => r.rows[0]);
const position = (s: PaymentScenario) => owner(s, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
const refund = (s: PaymentScenario, external: string, cents: number, kind: string) =>
  owner(s, (q) => q(`select * from public.request_payment_refund($1,$2,null,$3,$4,$5,'synthetic refund',$6)`, [s.studioId, s.appointmentId, external, cents, kind, randomUUID()])).then((r) => r.rows[0]);
const portal = (s: PaymentScenario) => asRole("service_role", (q) => q(`select * from public.list_client_part_paid_visits($1,$2)`, [s.studioId, s.clientId])).then((r) => r.rows as Row[]);
const settlementRow = (id: string) => adminQuery(`select to_jsonb(t) as t from public.appointment_settlements t where id = $1`, [id]).then((r) => r.rows[0].t as Row);
const bills = (s: PaymentScenario) => adminQuery(`select * from public.visit_bills where appointment_id = $1 order by created_at, superseded_at nulls last`, [s.appointmentId]).then((r) => r.rows as Row[]);
const token = () => randomUUID().replaceAll("-", "").slice(0, 16);
const card = (s: PaymentScenario, cents: number, status: "ready" | "succeeded", live = true) =>
  adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad',$7,$8,(case when $8 then 'acct_synthetic_live' else (select stripe_account_id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1) end),
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1), $9, $10, $11
     returning id, visit_bill_id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, status, live,
      status === "ready" ? null : `pi_${token()}`, status === "succeeded" ? `ch_${token()}` : null, status === "succeeded" ? new Date().toISOString() : null],
  ).then((r) => r.rows[0] as Row);

describe("0622 the balance of a part payment gets its own bill", () => {
  it("collects the rest in cash with split payments off, and leaves the first payment's record as it was", async () => {
    const s = await visit();
    const first = await settle(s, 4000);
    const before = await settlementRow(first);
    expect((await owner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,true)`, [s.studioId, s.appointmentId]))).rows[0].result).toBe("split_payments_off");
    expect((await pay(s, "paid_cash", 6000)).result).toBe("split_payments_off");

    const made = await ensure(s, 6000);
    expect(made).toMatchObject({ result: "created", total_cents: 6000, currency: "cad" });
    expect(await ensure(s, 6000)).toMatchObject({ result: "exists", bill_id: made.bill_id });
    expect(await bills(s)).toMatchObject([{ id: made.bill_id, opening_settlement_id: first, tax_settings_id: null, reference_fee_cents: null }]);
    expect(await portal(s)).toMatchObject([{ total_cents: FEE, owed_cents: 6000, unconfirmed_cents: 0 }]);

    expect((await pay(s, "paid_cash", 2500)).result).toBe("recorded");
    expect(await portal(s)).toMatchObject([{ total_cents: FEE, owed_cents: 3500 }]);
    expect((await pay(s, "paid_cash", 3501)).result).toBe("exceeds_balance");
    expect((await pay(s, "paid_cash", 3500)).result).toBe("recorded");
    expect((await position(s)).outstanding_cents).toBe(0);
    expect((await pay(s, "paid_cash", 1)).result).toBe("exceeds_balance");
    expect(await portal(s)).toEqual([]);
    expect(await settlementRow(first)).toEqual(before);
  });

  it("holds a transfer as unconfirmed until the owner confirms it, and reserves its amount", async () => {
    const s = await visit();
    await settle(s, 4000);
    await ensure(s, 6000);
    const t = await pay(s, "paid_e_transfer", 6000);
    expect(t).toMatchObject({ result: "recorded", state: "pending_confirmation" });
    expect(await portal(s)).toMatchObject([{ total_cents: FEE, owed_cents: 6000, unconfirmed_cents: 6000 }]);
    expect((await pay(s, "paid_cash", 6000)).result).toBe("reserved_for_pending_transfer");
    expect((await owner(s, (q) => q(`select * from public.confirm_visit_external_payment($1,$2)`, [s.studioId, t.payment_id]))).rows[0].result).toBe("confirmed");
    expect(await portal(s)).toEqual([]);
  });

  it("refuses a balance other than the one shown, and writes nothing", async () => {
    const s = await visit();
    await settle(s, 4000);
    for (const seen of [5999, 6001, FEE]) expect(await ensure(s, seen)).toMatchObject({ result: "balance_changed", bill_id: null, total_cents: 6000 });
    expect((await ensure(s, 0)).result).toBe("invalid_input");
    expect(await bills(s)).toEqual([]);
  });

  it("$0 recorded as collected leaves the whole fee to collect", async () => {
    const s = await visit();
    await settle(s, 0);
    expect(await ensure(s, FEE)).toMatchObject({ result: "created", total_cents: FEE });
  });

  it("makes no bill where there is no part payment to follow", async () => {
    const none = await visit();
    expect((await ensure(none, 6000)).result).toBe("no_part_payment");
    for (const [method, cents, quoted] of [["paid_cash", FEE, FEE], ["waived", 4000, FEE], ["still_owes", 4000, FEE], ["paid_cash", 4000, null]] as const) {
      const s = await visit();
      await settle(s, cents, { method, quoted });
      expect((await ensure(s, 6000)).result, `${method} ${cents}/${quoted}`).toBe("no_part_payment");
      expect(await bills(s)).toEqual([]);
    }
  });

  it("makes no bill beside card money or a prepared card payment", async () => {
    const paid = await visit();
    await card(paid, 3000, "succeeded");
    await settle(paid, 4000);
    expect((await ensure(paid, 6000)).result).toBe("card_payment_exists");
    const ready = await visit();
    await card(ready, 3000, "ready");
    await settle(ready, 4000);
    expect((await ensure(ready, 6000)).result).toMatch(/^card_(attempt_prepared|payment_exists)$/);
    expect([...(await bills(paid)), ...(await bills(ready))]).toEqual([]);
  });

  it("changes nothing for a studio with split payments on: an ordinary bill has no earlier payment", async () => {
    const s = await visit();
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
    const r = (await owner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,true)`, [s.studioId, s.appointmentId]))).rows[0];
    expect(r).toMatchObject({ result: "created", total_cents: FEE });
    expect((await bills(s))[0].opening_settlement_id).toBeNull();
    expect(await ensure(s, 6000)).toMatchObject({ result: "exists", bill_id: r.bill_id });
  });
});

describe("0622 refunds of a balance payment", () => {
  it("a returned payment and a price reduction both work with split payments off, and the link is kept", async () => {
    const s = await visit();
    const first = await settle(s, 4000);
    await ensure(s, 6000);
    const p = await pay(s, "paid_cash", 5000);
    expect((await refund(s, p.payment_id, 1000, "payment_reversal")).result).toBe("requested");
    expect(await portal(s)).toMatchObject([{ total_cents: FEE, owed_cents: 1000, returned_cents: 1000 }]);
    expect((await refund(s, p.payment_id, 2000, "price_reduction")).result).toBe("requested");
    expect(await portal(s)).toMatchObject([{ total_cents: FEE - 2000, owed_cents: 1000, returned_cents: 1000 }]);
    expect((await bills(s)).map((b) => b.opening_settlement_id)).toEqual([first, first]);
    expect((await refund(s, p.payment_id, 2001, "payment_reversal")).result).toBe("exceeds_refundable");
  });
});

describe("0622 the tax recorded with the first payment", () => {
  async function taxedVisit(rate: number, collected: number) {
    const s = (await visit()) as PaymentScenario & { serviceId: string };
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
    await adminQuery(`update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1`, [s.appointmentId]);
    await owner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,'123456789RT0001','2020-01-01'::date)`, [s.studioId]));
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,'support@example.test')`, [s.studioId, randomUUID()]);
    const tax = (await owner(s, (q) => q(`select * from public.create_studio_tax($1,'Studio tax',$2,'2027-01-01'::date,true)`, [s.studioId, rate]))).rows[0].studio_tax_id;
    await owner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax]));
    expect((await owner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId]))).rows[0].result).toBe("on");
    const r = (await owner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,'paid_cash',$3,null,true)`, [s.studioId, s.appointmentId, collected]))).rows[0];
    return { s, first: r.settlement_id as string, tax };
  }

  it("the two parts add up to the tax on the whole fee, whatever the studio charges now", async () => {
    for (const [rate, collected] of [[13000, 5000], [9975, 3333], [13000, 1], [5000, 10499]] as const) {
      const { s, first, tax } = await taxedVisit(rate, collected);
      const opening = await settlementRow(first);
      const whole = FEE + Math.round((FEE * rate) / 100000);
      await owner(s, (q) => q(`select * from public.end_studio_tax($1,$2,'2027-01-31'::date)`, [s.studioId, tax]));
      const made = await ensure(s, whole - collected);
      expect(made, `${rate} ${collected}`).toMatchObject({ result: "created", total_cents: whole - collected });
      const [b] = await bills(s);
      expect(b.tax_cents + opening.tax_cents).toBe(whole - FEE);
      expect(b.subtotal_cents + opening.subtotal_cents).toBe(FEE);
      expect(b.tax_settings_id).toBe(opening.tax_settings_id);
      const lines = (await adminQuery(`select label, rate_milli_pct, tax_cents from public.sale_tax_lines where sale_kind = 'visit_bill' and sale_id = $1`, [b.id])).rows;
      expect(lines).toEqual([{ label: "Studio tax", rate_milli_pct: rate, tax_cents: b.tax_cents }]);
      expect(await portal(s)).toMatchObject([{ total_cents: whole, owed_cents: whole - collected }]);
    }
  });

  it("a price reduction gives back the balance's share of tax only", async () => {
    const { s, first } = await taxedVisit(13000, 5000);
    await ensure(s, 6300);
    const p = await pay(s, "paid_cash", 6300);
    expect((await refund(s, p.payment_id, 1130, "price_reduction")).result).toBe("requested");
    const live = (await bills(s)).find((b) => b.superseded_at === null)!;
    expect(live).toMatchObject({ total_cents: 5170, opening_settlement_id: first });
    expect(live.subtotal_cents + live.tax_cents).toBe(5170);
  });

  it("a corrected first payment keeps the visit's tax to the cent, at the recorded rate, before and after a later payment", async () => {
    for (const [rate, collected, really] of [[13000, 5000, 4000], [9975, 3333, 6667], [13000, 1, 0], [5000, 10499, 1], [13000, 5000, 5001]] as const) {
      const { s, first, tax } = await taxedVisit(rate, collected);
      const whole = FEE + Math.round((FEE * rate) / 100000);
      await owner(s, (q) => q(`select * from public.end_studio_tax($1,$2,'2027-01-31'::date)`, [s.studioId, tax]));
      await ensure(s, whole - collected);
      expect((await pay(s, "paid_cash", 1)).result).toBe("recorded");
      const fixed = await correct(s, first, really);
      if (really > collected && whole - collected - 1 < really - collected) { expect(fixed.result).toBe("exceeds_visit_total"); continue; }
      expect(fixed.result, `${rate} ${collected} ${really}`).toBe("corrected");
      const now_ = await settlementRow(fixed.payment_id);
      const b = await liveBill(s);
      expect(now_.subtotal_cents + now_.tax_cents).toBe(really);
      expect(b.tax_cents + now_.tax_cents).toBe(whole - FEE);
      expect(b.total_cents + really).toBe(whole);
      for (const [kind, id, total] of [["settlement", fixed.payment_id, now_.tax_cents], ["visit_bill", b.id, b.tax_cents]] as const)
        expect((await adminQuery(`select coalesce(sum(tax_cents),0)::int n, min(rate_milli_pct) r from public.sale_tax_lines where sale_kind = $1 and sale_id = $2`, [kind, id])).rows[0]).toEqual({ n: total, r: rate });
      const back = await correct(s, fixed.payment_id, collected, { reason: "It was right" });
      expect(back.result).toBe("corrected");
      expect((await liveBill(s)).tax_cents).toBe((await bills(s))[0].tax_cents);
    }
  });

  it("a taxed price reduction still fits after the first payment was corrected down, up to the whole balance", async () => {
    const { s, first } = await taxedVisit(13000, 9040);
    await ensure(s, 2260);
    expect((await correct(s, first, 2260)).result).toBe("corrected");
    const p = await pay(s, "paid_cash", 9040);
    expect((await refund(s, p.payment_id, 3000, "price_reduction")).result).toBe("requested");
    expect((await refund(s, p.payment_id, 6040, "price_reduction")).result).toBe("requested");
    expect(await liveBill(s)).toMatchObject({ total_cents: 0, tax_cents: 0 });
    expect((await adminQuery(`select sum(reversed_tax_cents)::int n from public.payment_refunds where appointment_id = $1`, [s.appointmentId])).rows[0].n).toBe(1040);
  });

  it("a cent of rounding never makes a correction unavailable", async () => {
    const { s, first } = await taxedVisit(9975, 5433);
    await ensure(s, 5565);
    const p = await pay(s, "paid_cash", 2008);
    expect((await refund(s, p.payment_id, 2008, "price_reduction")).result).toBe("requested");
    const fixed = await correct(s, first, 8990);
    expect(fixed.result).toBe("corrected");
    const now_ = await settlementRow(fixed.payment_id);
    const b = await liveBill(s);
    expect([now_.subtotal_cents + now_.tax_cents, b.total_cents, b.tax_cents]).toEqual([8990, 0, 0]);
    expect((await adminQuery(`select coalesce(sum(tax_cents),0)::int n from public.sale_tax_lines where sale_kind = 'settlement' and sale_id = $1`, [fixed.payment_id])).rows[0].n).toBe(now_.tax_cents);
  });

  it("recorded tax with no lines is not guessed", async () => {
    const { s, first } = await taxedVisit(13000, 5000);
    const db = new Client({ connectionString: resolveLocalDbUrl() });
    await db.connect();
    await db.query("begin; set local session_replication_role = replica");
    await db.query(`delete from public.sale_tax_lines where sale_id = $1`, [first]);
    await db.query("commit");
    await db.end();
    expect((await ensure(s, 6300)).result).toBe("tax_unavailable");
  });

  it("a receipt for a balance payment says the bill followed an earlier payment", async () => {
    const { s } = await taxedVisit(13000, 5000);
    const made = await ensure(s, 6300);
    const p = await pay(s, "paid_cash", 2000);
    const snapshot = (await adminQuery(`select public.payment_receipt_snapshot($1,'visit_external_payment',$2) as r`, [s.studioId, p.payment_id])).rows[0].r;
    expect(snapshot.bill).toEqual({ id: made.bill_id, total_cents: 6300, earlier_paid_cents: 5000 });
  });
});

describe("0622 card payments on the balance", () => {
  const claim = (s: PaymentScenario, id: string) => adminQuery(`select result from public.claim_session_payment_charge_attempt($1,$2,$3)`, [id, s.practitionerId, `synthetic_${token()}`]).then((r) => r.rows[0].result as string);

  it("a card is stamped with the balance bill, and can never be more than it", async () => {
    const s = await visit();
    await settle(s, 4000);
    const made = await ensure(s, 6000);
    await expect(card(s, 6001, "succeeded")).rejects.toMatchObject({ code: "PY002" });
    expect((await card(s, 6000, "succeeded")).visit_bill_id).toBe(made.bill_id);
    expect((await position(s)).outstanding_cents).toBe(0);
    expect(await portal(s)).toEqual([]);
  });

  it("the last check before Stripe refuses a settled visit's card, and allows it once the balance has a bill", async () => {
    const s = await seedEligibleQuickCheckoutScenario({ label: "balance-0622", bookedService: { name: "Synthetic service", priceCents: FEE } });
    created.push(s.studioId);
    const early = await card(s, 6000, "ready", false);
    await settle(s, 4000);
    expect(await claim(s, early.id)).toBe("settled_externally");
    await adminQuery(`update public.payment_charge_attempts set status = 'cancelled', cancelled_at = now(), cancelled_reason = 'synthetic' where id = $1`, [early.id]);
    await ensure(s, 6000);
    const later = await card(s, 6000, "ready", false);
    expect(later.visit_bill_id).not.toBeNull();
    expect(await claim(s, later.id)).toBe("claimed");
  });
});

describe("0622 who, and at the same moment", () => {
  it("only the studio's own owner can make it: not staff, another studio, a signed-out caller or the server role", async () => {
    const s = await visit();
    await settle(s, 4000);
    const staff = await seedMember(s as never, "balance-staff");
    const other = await seedStudio("balance-other");
    const args = [s.studioId, s.appointmentId, 6000, true];
    for (const user of [staff.userId, other.userId]) {
      const refused = await (asUser(user, ((q: Q) => q(ENSURE, args)) as never) as Promise<{ rows: Row[] }>).then((r) => r.rows[0].result, (e: { code?: string }) => e.code);
      expect(["not_owner", "42501", "23514"]).toContain(refused);
    }
    for (const role of ["anon", "service_role"] as const) await expect(asRole(role, (q) => q(ENSURE, args))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("authenticated", (q) => q(`select public.visit_takes_bill_payments($1,$2)`, [s.studioId, s.appointmentId]))).rejects.toMatchObject({ code: "42501" });
    expect(await bills(s)).toEqual([]);
  });

  it("another studio's visit is not found, and the link cannot be forged, moved or removed", async () => {
    const [a, b] = [await visit(), await visit()];
    const first = await settle(a, 4000);
    expect((await owner(b, (q) => q(ENSURE, [b.studioId, a.appointmentId, 6000, true]))).rows[0].result).toBe("not_found");
    const forge = (s: PaymentScenario) => adminQuery(
      `insert into public.visit_bills (studio_id, appointment_id, currency, total_cents, created_by_practitioner_id, opening_settlement_id) values ($1,$2,'cad',100,$3,$4)`,
      [s.studioId, s.appointmentId, s.practitionerId, first]);
    await expect(forge(b)).rejects.toMatchObject({ code: "23514" });
    await ensure(a, 6000);
    await expect(adminQuery(`update public.visit_bills set opening_settlement_id = null where appointment_id = $1`, [a.appointmentId])).rejects.toMatchObject({ code: "23514" });
  });

  it("two taps at once make one bill, and two full payments at once collect the balance once", async () => {
    const s = await visit();
    await settle(s, 4000);
    const made = await Promise.all([ensure(s, 6000), ensure(s, 6000), ensure(s, 6000)]);
    expect(made.map((r) => r.result).sort()).toEqual(["created", "exists", "exists"]);
    const paid = await Promise.all([pay(s, "paid_cash", 6000), pay(s, "paid_cash", 6000)]);
    expect(paid.map((r) => r.result).sort()).toEqual(["exceeds_balance", "recorded"]);
    expect(await bills(s)).toHaveLength(1);
  });

  it("once the balance has a bill the first payment is corrected only by its own command, and never recorded twice", async () => {
    const s = await visit();
    const first = await settle(s, 4000);
    await ensure(s, 6000);
    await expect(owner(s, (q) => q(`select * from public.supersede_appointment_settlement($1,$2,'paid_cash',5000,'synthetic correction',null,true)`, [s.studioId, first]))).rejects.toMatchObject({ code: "PY004" });
    expect((await settlementRow(first)).superseded_at).toBeNull();
  });

  it("an unfinished visit gets none", async () => {
    const s = await visit();
    await settle(s, 4000);
    await adminQuery(`update public.appointments set status = 'confirmed' where id = $1`, [s.appointmentId]);
    expect((await ensure(s, 6000)).result).toBe("not_completed");
  });

  it("a price that rises before the payment is recorded never becomes a balance", async () => {
    const s = await visit();
    const correct = (id: string, method: string, cents: number) =>
      owner(s, (q) => q(`select * from public.supersede_appointment_settlement($1,$2,$3,$4,'synthetic correction',null,true)`, [s.studioId, id, method, cents])).then((r) => r.rows[0]);
    const owes = await settle(s, FEE, { method: "still_owes" });
    await adminQuery(`update public.services set price_cents = $2 where id = (select service_id from public.appointments where id = $1)`, [s.appointmentId, FEE + 2000]);
    const paid = await correct(owes, "paid_cash", FEE);
    expect(paid.result).toBe("corrected");
    expect((await settlementRow(paid.settlement_id)).quoted_amount_cents).toBe(FEE);
    expect((await ensure(s, 2000)).result).toBe("no_part_payment");
    const short = await correct(paid.settlement_id, "paid_cash", 4000);
    expect((await settlementRow(short.settlement_id)).quoted_amount_cents).toBe(FEE);
    expect(await ensure(s, 6000)).toMatchObject({ result: "created", total_cents: 6000 });
  });

  it.each([["a later price", 12000, FEE], ["a lower amount owed", FEE, 6000]])("refuses when an older corrected record holds %s", async (_name, quoted, owed) => {
    const s = await visit();
    const owes = await settle(s, owed, { method: "still_owes" });
    const next = randomUUID();
    // A record from before 0622: written without the triggers, because the rule it breaks is one of them.
    await adminQuery(`begin; set local session_replication_role = replica;
      insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id, supersedes_id, supersede_reason, superseded_at, superseded_by_settlement_id)
      select '${next}', studio_id, appointment_id, 'paid_cash', ${owed}, currency, ${quoted}, recorded_by_practitioner_id, id, 'synthetic correction', now(), '${owes}' from public.appointment_settlements where id = '${owes}';
      update public.appointment_settlements set superseded_at = now(), superseded_by_settlement_id = '${next}' where id = '${owes}';
      update public.appointment_settlements set superseded_at = null, superseded_by_settlement_id = null where id = '${next}'; commit;`);
    expect(await bills(s)).toEqual([]);
    expect((await ensure(s, quoted - owed)).result).toBe("recorded_fee_changed");
  });

});

const CORRECT = "select * from public.correct_visit_payment($1,$2,$3,$4,$5,$6,$7)";
const correct = (s: PaymentScenario, id: string, cents: number, over: { method?: string; reason?: string; submission?: string } = {}) =>
  owner(s, (q) => q(CORRECT, [s.studioId, s.appointmentId, id, over.method ?? "paid_cash", cents, over.reason ?? "synthetic: typed wrong", over.submission ?? randomUUID()])).then((r) => r.rows[0]);
const externals = (s: PaymentScenario) => adminQuery(`select * from public.visit_external_payments where appointment_id = $1 order by recorded_at, id`, [s.appointmentId]).then((r) => r.rows as Row[]);
const liveBill = (s: PaymentScenario) => bills(s).then((b) => b.find((x) => x.superseded_at === null)!);

describe("0622 correcting an earlier payment after a later one", () => {
  // Sam, 24 Dec 2026: $300 treatment, $100 then $100; the first was really $80, so $120 is left.
  async function twoPayments(first = 10000, second = 10000) {
    const s = await visit();
    const opening = await settle(s, first, { quoted: 30000 });
    expect((await ensure(s, 30000 - first)).result).toBe("created");
    const later = await pay(s, "paid_cash", second);
    expect(later.result).toBe("recorded");
    return { s, opening, later: later.payment_id as string };
  }

  it("moves the balance by the difference, keeps the old record with who, when and why, and counts each payment once", async () => {
    const { s, opening, later } = await twoPayments();
    const before = await settlementRow(opening);
    const out = await correct(s, opening, 8000, { reason: "Client handed over $80" });
    expect(out).toMatchObject({ result: "corrected", source: "settlement" });
    expect(await position(s)).toMatchObject({ total_cents: 22000, confirmed_cents: 10000, outstanding_cents: 12000 });
    expect(await portal(s)).toMatchObject([{ total_cents: 30000, owed_cents: 12000 }]);
    const old = await settlementRow(opening);
    expect(old).toMatchObject({ ...before, superseded_at: old.superseded_at, superseded_by_settlement_id: out.payment_id, updated_at: old.updated_at });
    expect(await settlementRow(out.payment_id)).toMatchObject({ supersedes_id: opening, supersede_reason: "Client handed over $80", recorded_by_practitioner_id: s.practitionerId, quoted_amount_cents: 30000, amount_cents: 8000 });
    expect((await liveBill(s)).opening_settlement_id).toBe(out.payment_id);
    expect(await externals(s)).toMatchObject([{ id: later, state: "confirmed", amount_cents: 10000 }]);
    expect((await pay(s, "paid_cash", 12001)).result).toBe("exceeds_balance");
    expect((await pay(s, "paid_cash", 12000)).result).toBe("recorded");
    expect((await position(s)).outstanding_cents).toBe(0);
  });

  it("corrects a later payment: amount, how it was paid, and a payment entered twice", async () => {
    const { s, later } = await twoPayments();
    const fixed = await correct(s, later, 9000, { method: "paid_e_transfer", reason: "It was a transfer" });
    expect(fixed).toMatchObject({ result: "corrected", source: "visit_external_payment" });
    let rows = await externals(s);
    expect(rows.find((r) => r.id === later)).toMatchObject({ state: "voided", amount_cents: 10000, void_reason: "It was a transfer", voided_by_practitioner_id: s.practitionerId });
    expect(rows.find((r) => r.id === later)!.confirmed_at).not.toBeNull();
    expect(rows.find((r) => r.id === fixed.payment_id)).toMatchObject({ state: "confirmed", method: "paid_e_transfer", amount_cents: 9000, corrects_payment_id: later });
    expect((await position(s)).outstanding_cents).toBe(11000);
    const twice = await pay(s, "paid_cash", 9000);
    expect(await correct(s, twice.payment_id, 0, { reason: "Entered twice" })).toMatchObject({ result: "corrected", payment_id: twice.payment_id });
    expect(await correct(s, twice.payment_id, 0, { reason: "Entered twice" })).toMatchObject({ result: "already_corrected" });
    rows = await externals(s);
    expect(rows.filter((r) => r.state === "confirmed").map((r) => r.amount_cents)).toEqual([9000]);
    expect((await position(s)).outstanding_cents).toBe(11000);
  });

  it("a first payment that never happened leaves the whole fee to collect, and can be corrected again", async () => {
    const { s, opening } = await twoPayments();
    const none = await correct(s, opening, 0, { reason: "Never paid" });
    expect(none.result).toBe("corrected");
    expect((await position(s)).outstanding_cents).toBe(20000);
    expect((await correct(s, none.payment_id, 20000)).result).toBe("corrected");
    expect((await position(s)).outstanding_cents).toBe(0);
    expect((await bills(s)).filter((b) => b.superseded_at === null)).toHaveLength(1);
  });

  it("answers a repeat with the first correction, refuses a stale one, and never counts more than the visit costs", async () => {
    const { s, opening, later } = await twoPayments();
    const submission = randomUUID();
    const one = await correct(s, later, 9000, { submission });
    expect(await correct(s, later, 9000, { submission })).toMatchObject({ result: "already_corrected", payment_id: one.payment_id });
    expect((await correct(s, later, 8500)).result).toBe("payment_changed");
    expect((await correct(s, opening, 8500, { submission })).result).toBe("submission_reused");
    expect((await correct(s, opening, 21001)).result).toBe("exceeds_visit_total");
    expect((await correct(s, one.payment_id, 20001)).result).toBe("exceeds_visit_total");
    expect((await correct(s, one.payment_id, 9000)).result).toBe("nothing_to_correct");
    const first = await correct(s, opening, 8000, { reason: "same" });
    expect(await correct(s, opening, 8000, { reason: "same" })).toMatchObject({ result: "already_corrected", payment_id: first.payment_id });
    expect((await externals(s)).filter((r) => r.state === "confirmed")).toHaveLength(1);
  });

  it("two devices correcting the same payment at once: one wins", async () => {
    const { s, opening } = await twoPayments();
    const out = await Promise.all([correct(s, opening, 8000, { reason: "a" }), correct(s, opening, 7000, { reason: "b" })]);
    expect(out.map((o) => o.result).sort()).toEqual(["corrected", "payment_changed"]);
    expect((await bills(s)).filter((b) => b.superseded_at === null)).toHaveLength(1);
  });

  it("waits for a card payment, a refund and a pending transfer, and never corrects a card payment", async () => {
    const { s, opening, later } = await twoPayments();
    const ready = (await card(s, 5000, "ready")).id as string;
    expect((await correct(s, opening, 8000)).result).toBe("payment_in_progress");
    expect((await correct(s, ready, 4000)).result).toBe("card_payment_not_corrected");
    await adminQuery(`update public.payment_charge_attempts set status = 'cancelled' where id = $1`, [ready]);
    expect((await refund(s, later, 1000, "payment_reversal")).result).toBe("requested");
    expect((await correct(s, later, 9000)).result).toBe("payment_refunded");
    const t = await pay(s, "paid_e_transfer", 2000);
    expect((await correct(s, t.payment_id, 1000)).result).toBe("transfer_pending");
    expect((await correct(s, opening, 8000)).result).toBe("corrected");
    expect((await position(s)).outstanding_cents).toBe(10000);
  });

  it("only the owner of that studio can correct, and nobody can move a payment around the command", async () => {
    const { s, opening, later } = await twoPayments();
    const other = await visit();
    for (const id of [opening, later]) {
      await expect(owner(other, (q) => q(CORRECT, [s.studioId, s.appointmentId, id, "paid_cash", 1, "x", randomUUID()]))).rejects.toThrow(/practitioner/i);
      expect((await owner(other, (q) => q(CORRECT, [other.studioId, other.appointmentId, id, "paid_cash", 1, "x", randomUUID()]))).rows[0].result).toBe("not_found");
    }
    await expect(adminQuery(`update public.visit_external_payments set state = 'voided', voided_by_practitioner_id = $2, void_reason = 'x' where id = $1`, [later, s.practitionerId])).rejects.toThrow(/not allowed/);
    await expect(owner(s, (q) => q(`select * from public.supersede_appointment_settlement($1,$2,'paid_cash',8000,'x',null,true)`, [s.studioId, opening]))).rejects.toThrow(/visit_is_billed/);
    expect((await correct(s, opening, 8000, { reason: "  " })).result).toBe("invalid_input");
    expect((await correct(s, opening, -1)).result).toBe("invalid_input");
  });

  it("before any later payment, corrects the recorded payment alone and keeps its fee", async () => {
    const s = await visit();
    const opening = await settle(s, 10000, { quoted: 30000 });
    expect((await correct(s, opening, 30001)).result).toBe("exceeds_visit_total");
    expect((await correct(s, opening, 8000)).result).toBe("corrected");
    expect(await bills(s)).toEqual([]);
    expect(await ensure(s, 22000)).toMatchObject({ result: "created", total_cents: 22000 });
  });

  it("a price reduction after a correction still works out", async () => {
    const { s, opening, later } = await twoPayments();
    await correct(s, opening, 8000);
    expect((await refund(s, later, 2000, "price_reduction")).result).toBe("requested");
    expect(await position(s)).toMatchObject({ total_cents: 20000, outstanding_cents: 12000 });
  });
});

describe("0622 found by the independent review, 24 Dec 2026", () => {
  const RETRY = "select * from public.ensure_visit_balance_bill($1,$2,$3,true,$4)";
  it("a second device with an old balance collects nothing, and a repeat of the same submit still gets through", async () => {
    const s = await visit();
    await settle(s, 4000);
    await ensure(s, 6000);
    const mine = randomUUID();
    await pay(s, "paid_cash", 2000, mine);
    expect(await ensure(s, 6000)).toMatchObject({ result: "balance_changed", total_cents: 4000 });
    expect((await ensure(s, 4000)).result).toBe("exists");
    expect((await owner(s, (q) => q(RETRY, [s.studioId, s.appointmentId, 6000, mine]))).rows[0].result).toBe("exists");
    expect((await owner(s, (q) => q(RETRY, [s.studioId, s.appointmentId, 6000, randomUUID()]))).rows[0].result).toBe("balance_changed");
    const attempt = (await card(s, 1000, "ready")).id;
    await adminQuery(`update public.payment_charge_attempts set submission_id = $2 where id = $1`, [attempt, mine]).catch(() => undefined);
    expect((await ensure(s, 4000)).result).toBe("balance_changed");
  });

  it("a first payment that never happened can be removed when the fee was adjusted at checkout", async () => {
    const s = await visit();
    const r = await owner(s, (q) => q(`select * from public.record_adjusted_appointment_settlement($1,$2,'paid_cash',4000,null,true,8000,'Loyalty')`, [s.studioId, s.appointmentId])).catch(() => null);
    const opening = r?.rows[0]?.settlement_id ?? (await adminQuery(
      `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, reference_fee_cents, fee_adjustment_reason, recorded_by_practitioner_id)
       values ($1,$2,'paid_cash',4000,'cad',8000,10000,'Loyalty',$3) returning id`, [s.studioId, s.appointmentId, s.practitionerId])).rows[0].id;
    await ensure(s, 4000);
    expect((await correct(s, opening, 0, { reason: "Never paid" })).result).toBe("corrected");
    expect((await position(s)).outstanding_cents).toBe(8000);
  });

  it("a corrected payment keeps the day the money was received, and only a correction can say so", async () => {
    const s = await visit();
    const opening = await settle(s, 4000);
    await ensure(s, 6000);
    const later = (await pay(s, "paid_cash", 3000)).payment_id as string;
    await adminQuery(`begin; set local session_replication_role = replica;
      update public.appointment_settlements set recorded_at = '2026-11-02T15:00:00Z' where id = '${opening}';
      update public.visit_external_payments set recorded_at = '2026-11-09T15:00:00Z', confirmed_at = '2026-11-09T15:00:00Z' where id = '${later}'; commit`, []);
    let first = (await correct(s, opening, 3000)).payment_id as string;
    first = (await correct(s, first, 3500, { reason: "again" })).payment_id as string;
    const second = (await correct(s, later, 2500)).payment_id as string;
    const dates = (await asRole("service_role", (q) => q(`select payment_id, paid_at from public.list_client_payment_receipts($1,$2)`, [s.studioId, s.clientId]))).rows as Row[];
    expect(Object.fromEntries(dates.map((d) => [d.payment_id, new Date(d.paid_at).toISOString()]))).toEqual({ [first]: "2026-11-02T15:00:00.000Z", [second]: "2026-11-09T15:00:00.000Z" });
    for (const [source, id, on] of [["settlement", first, "2026-11-02"], ["visit_external_payment", second, "2026-11-09"]])
      expect((await adminQuery(`select public.payment_receipt_snapshot($1,$2,$3) ->> 'paid_at' as at`, [s.studioId, source, id])).rows[0].at).toContain(on);
    const row = await settlementRow(first);
    expect(Date.now() - Date.parse(row.recorded_at)).toBeLessThan(600_000);
    await expect(adminQuery(`update public.appointment_settlements set received_at = now() where id = $1`, [first])).rejects.toThrow(/immutable/);
    const other = await visit();
    await expect(adminQuery(`insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id, received_at) values ($1,$2,'paid_cash',1,'cad',100,$3,now())`, [other.studioId, other.appointmentId, other.practitionerId])).rejects.toThrow(/received_at/);
  });

  it("says a transfer is waiting when that is why a correction does not fit", async () => {
    const s = await visit();
    const opening = await settle(s, 4000);
    await ensure(s, 6000);
    await pay(s, "paid_e_transfer", 6000);
    expect((await correct(s, opening, 5000)).result).toBe("reserved_for_pending_transfer");
    expect((await correct(s, opening, 10001)).result).toBe("exceeds_visit_total");
  });
});

describe("0622 one visit paid over several dates", () => {
  // Sam, 24 Dec 2026: $500 paid as $200 cash, $150 by transfer and $150 by card ends at $0.
  it("adds $200 cash, a $150 transfer and $150 by card to exactly $500, and a correction beside the card leaves the card alone", async () => {
    const s = await visit();
    const opening = await settle(s, 20000, { quoted: 50000 });
    await ensure(s, 30000);
    const t = await pay(s, "paid_e_transfer", 15000);
    await owner(s, (q) => q(`select * from public.confirm_visit_external_payment($1,$2)`, [s.studioId, t.payment_id]));
    expect((await position(s)).outstanding_cents).toBe(15000);
    const charged = await card(s, 15000, "succeeded");
    expect((await position(s)).outstanding_cents).toBe(0);
    expect(await portal(s)).toEqual([]);
    expect((await correct(s, opening, 20001)).result).toBe("exceeds_visit_total");
    expect((await correct(s, charged.id as string, 10000)).result).toBe("card_payment_not_corrected");
    expect((await correct(s, opening, 18000, { reason: "It was $180" })).result).toBe("corrected");
    expect(await portal(s)).toMatchObject([{ total_cents: 50000, owed_cents: 2000 }]);
    expect((await adminQuery(`select amount_cents, status from public.payment_charge_attempts where id = $1`, [charged.id])).rows[0]).toEqual({ amount_cents: 15000, status: "succeeded" });
  });
});

describe("0622 the balance shown is checked in the same step as the payment", () => {
  const BALANCE = "select * from public.record_balance_payment($1,$2,$3,true,$4,$5,$6,null)";
  const collect = (s: PaymentScenario, shown: number, cents: number, submission: string = randomUUID(), method = "paid_cash") =>
    owner(s, (q) => q(BALANCE, [s.studioId, s.appointmentId, shown, method, cents, submission])).then((r) => r.rows[0]);
  const cardShown = (s: PaymentScenario, shown: number, cents: number, submission: string = randomUUID()) =>
    adminQuery(
      `insert into public.payment_charge_attempts
         (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
          client_payment_method_id, card_authorization_signature_id, submission_id, shown_balance_cents)
       select $1,'session_payment',$2,$3,$4,$5,$6,'cad','ready',true,'acct_synthetic_live',
          (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
          (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1), $7, $8
       returning id`,
      [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, submission, shown]).then(() => "recorded", (e: { code: string }) => e.code);
  const partPaid = async () => { const s = await visit(); await settle(s, 0); return s; };
  const left = async (s: PaymentScenario) => (await position(s)).outstanding_cents;

  // The automated review's example: $40 and $40 against a shown $100 both fit, so only the shown balance can stop the second.
  it.each([1, 2, 3, 4, 5])("two devices that both show the whole balance cannot each take a part of it (round %i)", async () => {
    const s = await partPaid();
    const out = await Promise.all([collect(s, FEE, 4000), collect(s, FEE, 4000)]);
    expect(out.map((r) => r.result).sort()).toEqual(["balance_changed", "recorded"]);
    expect(await left(s)).toBe(6000);
    expect(await collect(s, 6000, 4000)).toMatchObject({ result: "recorded" });
  });

  it.each([1, 2, 3, 4, 5])("nor two cards, nor a card beside cash (round %i)", async () => {
    const s = await partPaid();
    await ensure(s, FEE);
    expect((await Promise.all([cardShown(s, FEE, 4000), cardShown(s, FEE, 4000)])).sort()).toEqual(["PY005", "recorded"]);
    expect(await left(s)).toBe(6000);
    const mixed = await Promise.all([cardShown(s, 6000, 1000), collect(s, 6000, 1000).then((r) => r.result as string)]);
    expect(mixed.filter((r) => r === "recorded")).toHaveLength(1);
    expect(["PY005", "balance_changed"]).toContain(mixed.find((r) => r !== "recorded"));
    expect(await left(s)).toBe(5000);
  });

  it("a double click is one payment, in cash or by card", async () => {
    const s = await partPaid();
    const mine = randomUUID();
    const out = await Promise.all([collect(s, FEE, 4000, mine), collect(s, FEE, 4000, mine)]);
    expect(out.map((r) => r.result).sort()).toEqual(["already_recorded", "recorded"]);
    expect(new Set(out.map((r) => r.payment_id)).size).toBe(1);
    const tap = randomUUID();
    expect((await Promise.all([cardShown(s, 6000, 2000, tap), cardShown(s, 6000, 2000, tap)])).sort()).toEqual(["23505", "recorded"]);
    expect(await left(s)).toBe(4000);
  });

  it("writes nothing for a changed balance, a balance that is not known, or someone who is not the owner", async () => {
    const s = await partPaid();
    for (const shown of [FEE - 1, FEE + 1, 0]) expect((await collect(s, shown, 100)).result).not.toBe("recorded");
    expect(await cardShown(s, FEE, 100)).toBe("PY005");
    expect(await bills(s)).toEqual([]);
    const other = await visit();
    expect((await owner(other, (q) => q(BALANCE, [s.studioId, s.appointmentId, FEE, "paid_cash", 100, randomUUID()])).then((r) => r.rows[0].result, () => "refused"))).not.toBe("recorded");
    await expect(asRole("anon", (q) => q(BALANCE, [s.studioId, s.appointmentId, FEE, "paid_cash", 100, randomUUID()]))).rejects.toThrow(/permission denied/);
    expect(await bills(s)).toEqual([]);
  });
});

describe("0622 balances above $2,000", () => {
  it.each([1, 100, 50000, 199999, 200000, 200001, 250000, 500000, 1000000, 99999998])("collects a balance of %i cents exactly", async (owed) => {
    const s = await visit();
    await settle(s, 1, { quoted: owed + 1 });
    expect(await ensure(s, owed)).toMatchObject({ result: "created", total_cents: owed });
    expect((await pay(s, "paid_cash", owed + 1)).result).toBe(owed + 1 > 99999999 ? "invalid_input" : "exceeds_balance");
    for (const bad of [0, -1]) expect((await pay(s, "paid_cash", bad)).result).toBe("invalid_input");
    expect((await pay(s, "paid_cash", owed)).result).toBe("recorded");
    expect((await position(s)).outstanding_cents).toBe(0);
    expect((await pay(s, "paid_cash", 1)).result).toBe("exceeds_balance");
  });
  it("refuses an amount no provider takes", async () => {
    const s = await visit();
    await settle(s, 1, { quoted: 200 });
    expect((await ensure(s, 100000000)).result).toBe("invalid_input");
    expect((await pay(s, "paid_cash", 100000000)).result).toMatch(/invalid_input|split_payments_off/);
  });
  it("a $5,000 visit can be recorded as part paid by the owner's own command", async () => {
    const s = await visit();
    await adminQuery(`update public.services set price_cents = 500000 where id = (select service_id from public.appointments where id = $1)`, [s.appointmentId]);
    const args = (await adminQuery(`select pg_get_function_identity_arguments(oid) as a from pg_proc where proname = 'record_appointment_settlement'`)).rows[0].a;
    const r = await owner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,'paid_cash',250000,null,true)`, [s.studioId, s.appointmentId])).catch((e) => { throw new Error(`${e.message} (${args})`); });
    expect(r.rows[0].result).toBe("recorded");
    expect(await ensure(s, 250000)).toMatchObject({ result: "created", total_cents: 250000 });
  });
});
