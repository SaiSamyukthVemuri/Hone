import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { computeServiceLineTax } from "@/lib/billing/tax/engine";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

import { useTaxPilot } from "./helpers/tax-pilot";

let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
const ACTOR = randomUUID();
const EMAIL = "support@example.test";
const REG = "123456789RT0001";
const created: string[] = [];
type Visit = PaymentScenario & { serviceId: string };
// Rows from pg are untyped; the assertions below pin their shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;

async function visit(o: { split?: boolean; taxes?: boolean; price?: number; at?: string } = {}): Promise<Visit> {
  const s = (await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: o.price ?? 8000 },
  })) as Visit;
  created.push(s.studioId);
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  const keys = [...(o.split === false ? [] : ["split_payments"]), ...(o.taxes === false ? [] : ["studio_taxes"])];
  for (const key of keys) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1, $2) on conflict do nothing`, [key, s.studioId]);
  }
  await at(s, o.at ?? "2027-01-15T17:00:00Z");
  return s;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key in ('split_payments', 'studio_taxes') and studio_id = any($1::uuid[])`, [created])
    .catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const at = (s: Visit, iso: string) =>
  adminQuery(`update public.appointments set starts_at = $2::timestamptz, ends_at = $2::timestamptz + interval '1 hour' where id = $1`, [s.appointmentId, iso]);
const asOwner = <T,>(s: Visit, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const createTax = (s: Visit, rate = 10000, from = "2027-01-01", label = "Studio tax") =>
  asOwner(s, (q) => q(`select * from public.create_studio_tax($1,$2,$3,$4::date,true)`, [s.studioId, label, rate, from]))
    .then((r) => r.rows[0].studio_tax_id as string);
const choose = (s: Visit, choice: string, tax: string | null = null, mode: string | null = null) =>
  asOwner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,$3,$4,$5)`, [s.studioId, s.serviceId, choice, tax, mode]))
    .then((r) => r.rows[0].result as string);
const endTax = (s: Visit, id: string, to: string) =>
  asOwner(s, (q) => q(`select * from public.end_studio_tax($1,$2,$3::date)`, [s.studioId, id, to])).then((r) => r.rows[0].result as string);
const withdraw = (s: Visit, id: string) =>
  asOwner(s, (q) => q(`select * from public.withdraw_studio_tax($1,$2)`, [s.studioId, id])).then((r) => r.rows[0].result as string);

// Settings, operator-recorded rules (both fee flags ON, so a fee that stays untaxed proves the pilot rule, not the flag),
// one named tax on the booked service, then collection on: the only activation path there is.
async function collecting(s: Visit, o: { rate?: number; from?: string; to?: string } = {}): Promise<string> {
  await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,$3)`,
    [s.studioId, ACTOR, EMAIL]);
  const tax = await createTax(s, o.rate ?? 10000, o.from ?? "2027-01-01");
  expect(await choose(s, "named_tax", tax, "exclusive")).toBe("saved");
  expect(await asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).then((r) => r.rows[0].result)).toBe("on");
  if (o.to) expect(await endTax(s, tax, o.to)).toBe("ended");
  return tax;
}

const ensure = (s: Visit, final: number | null = null, reason: string | null = null) =>
  asOwner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,$3,$4,false)`, [s.studioId, s.appointmentId, final, reason])).then((r) => r.rows[0]);
const bill = (id: string) => adminQuery(`select * from public.visit_bills where id = $1`, [id]).then((r) => r.rows[0] as Row);
const lines = (kind: string, id: string) =>
  adminQuery(`select * from public.sale_tax_lines where sale_kind = $1 and sale_id = $2`, [kind, id]).then((r) => r.rows as Row[]);
const taxCols = (r: Row) => ({ subtotal_cents: r.subtotal_cents, tax_cents: r.tax_cents, tax_date: r.tax_date && iso(r.tax_date), assessed: r.tax_settings_id !== null });
const iso = (d: unknown) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : d);
const UNTAXED = { subtotal_cents: null, tax_cents: null, tax_date: null, assessed: false };

async function billed(s: Visit, final: number | null = null, reason: string | null = null): Promise<Row> {
  const r = await ensure(s, final, reason);
  expect(r.result).toBe("created");
  const b = await bill(r.bill_id);
  expect(r.total_cents).toBe(b.total_cents);
  return { ...b, lines: await lines("visit_bill", b.id) };
}

const engineTax = (cents: number, rate: number) => {
  const r = computeServiceLineTax({
    priceCents: cents,
    choice: { kind: "named_tax", tax: { studioTaxId: "t", name: "Tax", rateMilliPct: rate, registrationNumber: null }, pricingMode: "exclusive" },
  });
  if (!r.ok) throw new Error(r.error);
  return r.value.taxCents;
};

describe("0446 the visit date decides the tax, inclusive of both ends", () => {
  it("a visit the day before the tax starts is assessed with no tax and no line", async () => {
    const s = await visit({ at: "2026-12-31T17:00:00Z" });
    await collecting(s, { from: "2027-01-01" });
    const b = await billed(s);
    expect(b.total_cents).toBe(8000);
    expect(taxCols(b)).toEqual({ subtotal_cents: 8000, tax_cents: 0, tax_date: "2026-12-31", assessed: true });
    expect(b.lines).toEqual([]);
  });
  it("a visit on the start date is taxed: $80.00 + $8.00 = $88.00, with one line carrying the tax snapshot", async () => {
    const s = await visit({ at: "2027-01-01T17:00:00Z" });
    const tax = await collecting(s, { from: "2027-01-01" });
    const b = await billed(s);
    expect(b.total_cents).toBe(8800);
    expect(taxCols(b)).toEqual({ subtotal_cents: 8000, tax_cents: 800, tax_date: "2027-01-01", assessed: true });
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0]).toMatchObject({
      studio_id: s.studioId, sale_kind: "visit_bill", sale_id: b.id, service_id: s.serviceId, studio_tax_id: tax,
      label: "Studio tax", rate_milli_pct: 10000, pricing_mode: "exclusive", taxable_cents: 8000, tax_cents: 800,
    });
    expect(iso(b.lines[0].tax_date)).toBe("2027-01-01");
    const settings = await adminQuery(`select id from public.studio_tax_settings where studio_id = $1 order by version desc limit 1`, [s.studioId]);
    expect(b.tax_settings_id).toBe(settings.rows[0].id);
  });
  it("a visit on the end date is taxed", async () => {
    const s = await visit({ at: "2027-01-31T17:00:00Z" });
    await collecting(s, { from: "2027-01-01", to: "2027-01-31" });
    expect(taxCols(await billed(s))).toMatchObject({ tax_cents: 800, tax_date: "2027-01-31" });
  });
  it("a visit the day after the end date is not taxed", async () => {
    const s = await visit({ at: "2027-02-01T17:00:00Z" });
    await collecting(s, { from: "2027-01-01", to: "2027-01-31" });
    const b = await billed(s);
    expect(b.total_cents).toBe(8000);
    expect(taxCols(b)).toEqual({ subtotal_cents: 8000, tax_cents: 0, tax_date: "2027-02-01", assessed: true });
    expect(b.lines).toEqual([]);
  });
  it("a bill made days after the visit uses the visit date, not today's: a tax that has since ended still applies", async () => {
    const s = await visit({ at: "2026-11-20T17:00:00Z" });
    await collecting(s, { from: "2026-11-01", to: "2026-11-30" });
    const b = await billed(s);
    expect(b.total_cents).toBe(8800);
    expect(taxCols(b)).toMatchObject({ tax_cents: 800, tax_date: "2026-11-20" });
  });
  it("the tax date is the visit's date in Toronto: 23:30 on 31 December is before the tax, 00:30 on 1 January is on it", async () => {
    const before = await visit({ at: "2027-01-01T04:30:00Z" });
    await collecting(before, { from: "2027-01-01" });
    const late = await billed(before);
    expect(taxCols(late)).toEqual({ subtotal_cents: 8000, tax_cents: 0, tax_date: "2026-12-31", assessed: true });
    const after = await visit({ at: "2027-01-01T05:30:00Z" });
    await collecting(after, { from: "2027-01-01" });
    const early = await billed(after);
    expect(taxCols(early)).toEqual({ subtotal_cents: 8000, tax_cents: 800, tax_date: "2027-01-01", assessed: true });
  });
});

describe("0446 no tax unless collection is on, the rollout is on and the service has a named tax", () => {
  it("collection off: today's bill, no tax columns and no lines", async () => {
    const s = await visit();
    await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
    await choose(s, "named_tax", await createTax(s, 10000, "2020-01-01"), "exclusive");
    const b = await billed(s);
    expect(b.total_cents).toBe(8000);
    expect(taxCols(b)).toEqual(UNTAXED);
    expect(b.lines).toEqual([]);
  });
  it("rollout off for the studio, with collection still recorded on: no tax", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = $1`, [s.studioId]);
    const b = await billed(s);
    expect(b.total_cents).toBe(8000);
    expect(taxCols(b)).toEqual(UNTAXED);
    expect(b.lines).toEqual([]);
  });
  it("collection off with no studio timezone still makes today's bill", async () => {
    const s = await visit();
    await adminQuery(`update public.studios set timezone = null where id = $1`, [s.studioId]);
    const b = await billed(s);
    expect(b.total_cents).toBe(8000);
    expect(taxCols(b)).toEqual(UNTAXED);
  });
  it("collection on with no studio timezone refuses the bill rather than guess the date", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    await adminQuery(`update public.studios set timezone = null where id = $1`, [s.studioId]);
    expect((await ensure(s)).result).toBe("tax_timezone_missing");
    expect((await adminQuery(`select 1 from public.visit_bills where studio_id = $1`, [s.studioId])).rowCount).toBe(0);
  });
  it("collection on with no studio timezone refuses every settlement path with the same distinct reason", async () => {
    const s = await visit({ split: false });
    await collecting(s, { from: "2020-01-01" });
    const owner = (sql: string, p: unknown[]) => asOwner(s, (q) => q(sql, p)).then((r) => r.rows[0]);
    const first = await owner(`select * from public.record_appointment_settlement($1,$2,'paid_cash',8000,null,false)`, [s.studioId, s.appointmentId]);
    expect(first.result).toBe("recorded");
    await adminQuery(`update public.studios set timezone = null where id = $1`, [s.studioId]);
    expect((await owner(`select * from public.supersede_appointment_settlement($1,$2,'paid_e_transfer',8000,'Synthetic correction',null,false)`,
      [s.studioId, first.settlement_id])).result).toBe("tax_timezone_missing");
    const other = await visit({ split: false });
    await collecting(other, { from: "2020-01-01" });
    await adminQuery(`update public.studios set timezone = null where id = $1`, [other.studioId]);
    const asOther = (sql: string) => asOwner(other, (q) => q(sql, [other.studioId, other.appointmentId])).then((r) => r.rows[0].result);
    expect(await asOther(`select * from public.record_appointment_settlement($1,$2,'paid_cash',8000,null,false)`)).toBe("tax_timezone_missing");
    expect(await asOther(`select * from public.record_adjusted_appointment_settlement($1,$2,'paid_cash',7000,null,false,8000,7000,'Synthetic loyalty price')`))
      .toBe("tax_timezone_missing");
    expect((await adminQuery(`select count(*)::int as n from public.appointment_settlements where studio_id = any($1::uuid[])`,
      [[s.studioId, other.studioId]])).rows[0].n).toBe(1);
  });
  it("an exempt service is assessed with no tax and no line", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    expect(await choose(s, "exempt")).toBe("saved");
    const b = await billed(s);
    expect(b.total_cents).toBe(8000);
    expect(taxCols(b)).toMatchObject({ subtotal_cents: 8000, tax_cents: 0, assessed: true });
    expect(b.lines).toEqual([]);
  });
  it("a service with no tax choice while collection is on is refused, never billed or settled with zero tax", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    expect(await choose(s, "no_tax_configured")).toBe("saved");
    expect((await ensure(s)).result).toBe("tax_unavailable");
    expect((await adminQuery(`select 1 from public.visit_bills where studio_id = $1`, [s.studioId])).rowCount).toBe(0);
    const o = await visit({ split: false });
    await collecting(o, { from: "2020-01-01" });
    expect(await choose(o, "no_tax_configured")).toBe("saved");
    const settle = await asOwner(o, (q) => q(`select * from public.record_appointment_settlement($1,$2,'paid_cash',8800,null,false)`,
      [o.studioId, o.appointmentId])).then((r) => r.rows[0]);
    expect(settle.result).toBe("tax_unavailable");
    expect((await adminQuery(`select 1 from public.appointment_settlements where studio_id = $1`, [o.studioId])).rowCount).toBe(0);
  });
  it("a service cannot carry tax included in the price, so a bill is only ever taxed on top", async () => {
    const s = await visit();
    const tax = await collecting(s, { from: "2020-01-01" });
    expect(await choose(s, "named_tax", tax, "inclusive")).toBe("invalid_input");
    await expect(adminQuery(`update public.studio_tax_services set pricing_mode = 'inclusive' where studio_id = $1`, [s.studioId]))
      .rejects.toThrow(/studio_tax_services_pricing_mode_check/);
    const b = await billed(s);
    expect(b.total_cents).toBe(8800);
    expect(b.lines.map((l: Row) => l.pricing_mode)).toEqual(["exclusive"]);
  });
});

describe("0446 the owner's adjusted price is the pre-tax subtotal", () => {
  it("$70.00 agreed for an $80.00 visit is taxed on $70.00", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    const b = await billed(s, 7000, "Synthetic loyalty price");
    expect(b.total_cents).toBe(7700);
    expect(b.reference_fee_cents).toBe(8000);
    expect(taxCols(b)).toMatchObject({ subtotal_cents: 7000, tax_cents: 700 });
    expect(b.lines.map((l: Row) => [l.taxable_cents, l.tax_cents])).toEqual([[7000, 700]]);
  });
  it("a taxed total over the bill cap is refused with a closed result, never a raised check", async () => {
    const s = await visit({ price: 195000 });
    await collecting(s, { from: "2020-01-01" });
    expect((await ensure(s)).result).toBe("invalid_input");
    expect((await adminQuery(`select 1 from public.visit_bills where studio_id = $1`, [s.studioId])).rowCount).toBe(0);
  });
  it("cash and card portions pay the bill's taxed total; a refund on the taxed bill still works", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    const b = await billed(s);
    const pay = await asOwner(s, (q) =>
      q(`select * from public.record_visit_external_payment($1,$2,'paid_cash',8800,$3,null)`, [s.studioId, s.appointmentId, randomUUID()])).then((r) => r.rows[0]);
    expect(pay.result).toBe("recorded");
    const position = await asOwner(s, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
    expect(position.total_cents).toBe(8800);
    const refund = await asOwner(s, (q) =>
      q(`select * from public.request_payment_refund($1,$2,null,$3,4400,'payment_reversal','synthetic refund',$4)`,
        [s.studioId, s.appointmentId, pay.payment_id, randomUUID()])).then((r) => r.rows[0]);
    expect(["recorded", "requested", "succeeded"]).toContain(refund.result);
    expect(await lines("visit_bill", b.id)).toHaveLength(1);
  });
  const cashPaid = (s: Visit, cents: number) =>
    asOwner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,'paid_cash',$3,$4,null)`, [s.studioId, s.appointmentId, cents, randomUUID()]))
      .then((r) => r.rows[0]);
  const reduce = (s: Visit, paymentId: string, cents: number) =>
    asOwner(s, (q) => q(`select * from public.request_payment_refund($1,$2,null,$3,$4,'price_reduction','synthetic reduction',$5)`,
      [s.studioId, s.appointmentId, paymentId, cents, randomUUID()])).then((r) => r.rows[0]);
  const footprint = (s: Visit) =>
    adminQuery(
      `select (select json_agg(json_build_object('id', b.id, 'total', b.total_cents, 'superseded', b.superseded_at is not null) order by b.created_at, b.id)
                 from public.visit_bills b where b.studio_id = $1) as bills,
              (select count(*)::int from public.payment_refunds r where r.studio_id = $1) as refunds,
              (select count(*)::int from public.sale_tax_lines l where l.studio_id = $1) as lines`,
      [s.studioId]).then((r) => r.rows[0]);
  it("a price reduction on a bill with tax recorded writes a reduced version carrying its tax split (0461)", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    const b = await billed(s);
    expect(b.tax_cents).toBe(800);
    const pay = await cashPaid(s, 8800);
    expect(pay.result).toBe("recorded");
    const r = await reduce(s, pay.payment_id, 1100);
    expect(r.result).toBe("requested");
    const reduced = await bill(r.bill_id);
    expect({ total: reduced.total_cents, subtotal: reduced.subtotal_cents, tax: reduced.tax_cents }).toEqual({ total: 7700, subtotal: 7000, tax: 700 });
    expect((await footprint(s)).lines).toBe(1);
  });
  it("a price reduction on an untaxed bill still writes a reduced bill version, as before", async () => {
    const s = await visit({ taxes: false });
    const b = await billed(s);
    expect(taxCols(b)).toEqual(UNTAXED);
    const pay = await cashPaid(s, 8000);
    const r = await reduce(s, pay.payment_id, 1000);
    expect(r.result).toBe("requested");
    expect(r.bill_id).not.toBeNull();
    const reduced = await bill(r.bill_id);
    expect(reduced.total_cents).toBe(7000);
    expect(reduced.supersedes_id).toBe(b.id);
    expect(taxCols(reduced)).toEqual(UNTAXED);
    expect((await bill(b.id)).superseded_at).not.toBeNull();
  });
  it("visit_bill_supersede gives a taxed bill's next version its tax split, never an untaxed one (0461)", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    const b = await billed(s);
    const next = await adminQuery(`select public.visit_bill_supersede($1,$2,7700,'synthetic reduction',$3) as id`, [s.studioId, s.appointmentId, s.practitionerId])
      .then((r) => r.rows[0].id as string);
    const v = await bill(next);
    expect({ total: v.total_cents, subtotal: v.subtotal_cents, tax: v.tax_cents, settings: v.tax_settings_id }).toEqual({ total: 7700, subtotal: 7000, tax: 700, settings: b.tax_settings_id });
  });
});

describe("0446 rounding is half-up and matches the engine", () => {
  const sqlTax = (s: Visit, cents: number[]) =>
    adminQuery(`select g as cents, t.tax_cents from unnest($3::int[]) g, lateral public.studio_sale_tax($1, $2, g) t order by g`,
      [s.studioId, s.appointmentId, cents]).then((r) => r.rows.map((x) => [x.cents, x.tax_cents]));

  it("pins the fixtures: $80 + $8, $123.45 + $12.31 QST, and exact half cents rounded up", async () => {
    const s = await visit();
    const ten = await collecting(s, { from: "2020-01-01" });
    expect(await sqlTax(s, [8000, 12345, 5, 15, 25])).toEqual([[5, 1], [15, 2], [25, 3], [8000, 800], [12345, 1235]]);
    const qst = await createTax(s, 9975, "2020-01-01", "QST");
    expect(await choose(s, "named_tax", qst, "exclusive")).toBe("saved");
    expect(await sqlTax(s, [12345])).toEqual([[12345, 1231]]);
    expect(ten).not.toBe(qst);
  });
  it.each([10000, 9975, 13000, 5000, 1, 30000])("agrees with the engine for every 7th cent up to $50 at rate %i", async (rate) => {
    const s = await visit();
    const tax = await collecting(s, { from: "2020-01-01", rate });
    expect(tax).toBeTruthy();
    const amounts = Array.from({ length: 715 }, (_, i) => i * 7).concat([200000]);
    const sql = await sqlTax(s, amounts);
    expect(sql).toEqual(amounts.map((c) => [c, engineTax(c, rate)]));
  });
});

describe("0446 a collected amount splits into the pre-tax price it covers and the tax in it", () => {
  const split = (s: Visit, cents: number[]) =>
    adminQuery(`select g as cents, t.subtotal_cents, t.tax_cents from unnest($3::int[]) g, lateral public.studio_sale_tax_from_collected($1, $2, g) t order by g`,
      [s.studioId, s.appointmentId, cents]).then((r) => r.rows.map((x) => [x.cents, x.subtotal_cents, x.tax_cents]));
  it.each([10000, 9975, 13000, 5000, 1, 30000])("an exact taxed total gives back the engine's price and tax at rate %i", async (rate) => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01", rate });
    const prices = Array.from({ length: 715 }, (_, i) => i * 7).concat([150000]);
    const totals = prices.map((p) => p + engineTax(p, rate));
    expect(await split(s, totals)).toEqual(prices.map((p, i) => [totals[i], p, engineTax(p, rate)]));
  });
  it.each([10000, 9975])("any amount covers the largest pre-tax price whose taxed total fits in it, at rate %i", async (rate) => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01", rate });
    const amounts = Array.from({ length: 2001 }, (_, i) => i);
    const rows = await split(s, amounts);
    for (const [cents, sub, tax] of rows) {
      expect(sub + tax, `${cents}`).toBe(cents);
      expect(sub + engineTax(sub, rate), `${cents}`).toBeLessThanOrEqual(cents);
      expect(sub + 1 + engineTax(sub + 1, rate), `${cents}`).toBeGreaterThan(cents);
    }
    if (rate === 10000) expect(rows[5]).toEqual([5, 4, 1]);
  });
  it("with no tax in effect the whole amount is the price", async () => {
    const s = await visit({ at: "2026-12-31T17:00:00Z" });
    await collecting(s, { from: "2027-01-01" });
    expect(await split(s, [7500])).toEqual([[7500, 7500, 0]]);
  });
});

describe("0446 settlements take the same tax from the same function", () => {
  const settle = (s: Visit, method: string, cents: number) =>
    asOwner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,$3,$4,null,false)`, [s.studioId, s.appointmentId, method, cents]))
      .then((r) => r.rows[0]);
  const settlement = (id: string) => adminQuery(`select * from public.appointment_settlements where id = $1`, [id]).then((r) => r.rows[0] as Row);

  it.each(["paid_cash", "paid_e_transfer", "paid_other_external", "still_owes"])("%s of exactly $88.00 on an $80.00 visit stores $88.00: $80.00 + $8.00, one line", async (method) => {
    const s = await visit({ split: false });
    const tax = await collecting(s, { from: "2020-01-01" });
    const r = await settle(s, method, 8800);
    expect(r.result).toBe("recorded");
    const row = await settlement(r.settlement_id);
    expect(row.amount_cents).toBe(8800);
    expect(row.quoted_amount_cents).toBe(8000);
    expect(taxCols(row)).toMatchObject({ subtotal_cents: 8000, tax_cents: 800, tax_date: "2027-01-15", assessed: true });
    expect((await lines("settlement", row.id)).map((l) => [l.studio_tax_id, l.taxable_cents, l.tax_cents])).toEqual([[tax, 8000, 800]]);
  });
  it("$75.00 cash on an $80.00 visit at 10% stores exactly $75.00, never more: $68.18 before tax + $6.82 tax", async () => {
    const s = await visit({ split: false });
    await collecting(s, { from: "2020-01-01" });
    const r = await settle(s, "paid_cash", 7500);
    expect(r.result).toBe("recorded");
    const row = await settlement(r.settlement_id);
    expect(row).toMatchObject({ amount_cents: 7500, quoted_amount_cents: 8000 });
    expect(taxCols(row)).toMatchObject({ subtotal_cents: 6818, tax_cents: 682 });
    expect((await lines("settlement", row.id)).map((l) => [l.taxable_cents, l.tax_cents])).toEqual([[6818, 682]]);
  });
  it("collection off: the settlement is today's amount with no tax columns and no lines", async () => {
    const s = await visit({ split: false });
    const r = await settle(s, "paid_cash", 8000);
    const row = await settlement(r.settlement_id);
    expect(row.amount_cents).toBe(8000);
    expect(taxCols(row)).toEqual(UNTAXED);
    expect(await lines("settlement", row.id)).toEqual([]);
  });
  it("a waived fee is not a sale: no tax and no line, even with collection on", async () => {
    const s = await visit({ split: false });
    await collecting(s, { from: "2020-01-01" });
    const r = await asOwner(s, (q) => q(`select * from public.waive_appointment_fee($1,$2,8000,null,false)`, [s.studioId, s.appointmentId])).then((x) => x.rows[0]);
    expect(r.result).toBe("recorded");
    const row = await settlement(r.settlement_id);
    expect(row.amount_cents).toBe(8000);
    expect(taxCols(row)).toEqual(UNTAXED);
    expect(await lines("settlement", row.id)).toEqual([]);
  });
  it("an adjusted checkout is taxed on the agreed price; more than the agreed price plus its tax is refused", async () => {
    const s = await visit({ split: false });
    await collecting(s, { from: "2020-01-01" });
    for (const [method, cents] of [["paid_cash", 7701], ["still_owes", 7600]] as const) {
      const over = await asOwner(s, (q) =>
        q(`select * from public.record_adjusted_appointment_settlement($1,$2,$3,$4,null,false,8000,7000,'Synthetic loyalty price')`,
          [s.studioId, s.appointmentId, method, cents])).then((x) => x.rows[0]);
      expect(over.result, `${method} ${cents}`).toBe("invalid_input");
    }
    const r = await asOwner(s, (q) =>
      q(`select * from public.record_adjusted_appointment_settlement($1,$2,'paid_cash',7700,null,false,8000,7000,'Synthetic loyalty price')`,
        [s.studioId, s.appointmentId])).then((x) => x.rows[0]);
    expect(r.result).toBe("recorded");
    const row = await settlement(r.settlement_id);
    expect(row).toMatchObject({ amount_cents: 7700, quoted_amount_cents: 7000, reference_fee_cents: 8000 });
    expect(taxCols(row)).toMatchObject({ subtotal_cents: 7000, tax_cents: 700 });
    expect((await lines("settlement", row.id)).map((l) => [l.taxable_cents, l.tax_cents])).toEqual([[7000, 700]]);
  });
  it("a correction is a new taxed sale with its own line; correcting an adjusted checkout compares the pre-tax amount", async () => {
    const s = await visit({ split: false });
    await collecting(s, { from: "2020-01-01" });
    const first = await asOwner(s, (q) =>
      q(`select * from public.record_adjusted_appointment_settlement($1,$2,'paid_cash',7700,null,false,8000,7000,'Synthetic loyalty price')`,
        [s.studioId, s.appointmentId])).then((x) => x.rows[0]);
    const fix = await asOwner(s, (q) =>
      q(`select * from public.supersede_appointment_settlement($1,$2,'paid_e_transfer',7700,'Synthetic correction',null,false)`,
        [s.studioId, first.settlement_id])).then((x) => x.rows[0]);
    expect(fix.result).toBe("corrected");
    const row = await settlement(fix.settlement_id);
    expect(row).toMatchObject({ amount_cents: 7700, quoted_amount_cents: 7000 });
    expect(taxCols(row)).toMatchObject({ subtotal_cents: 7000, tax_cents: 700 });
    expect(await lines("settlement", row.id)).toHaveLength(1);
    expect(await lines("settlement", first.settlement_id)).toHaveLength(1);
    const waived = await asOwner(s, (q) =>
      q(`select * from public.supersede_appointment_settlement($1,$2,'waived',7000,'Synthetic waiver',null,false)`,
        [s.studioId, fix.settlement_id])).then((x) => x.rows[0]);
    expect(waived.result).toBe("corrected");
    expect(taxCols(await settlement(waived.settlement_id))).toEqual(UNTAXED);
    expect(await lines("settlement", waived.settlement_id)).toEqual([]);
  });
  it("the stored amount is what was collected even near the cap: $1,950.00 collected is $1,772.73 + $177.27", async () => {
    const s = await visit({ split: false, price: 195000 });
    await collecting(s, { from: "2020-01-01" });
    expect((await settle(s, "paid_cash", 200001)).result).toBe("invalid_input");
    const r = await settle(s, "paid_cash", 195000);
    expect(r.result).toBe("recorded");
    const row = await settlement(r.settlement_id);
    expect(row.amount_cents).toBe(195000);
    expect(taxCols(row)).toMatchObject({ subtotal_cents: 177273, tax_cents: 17727 });
  });
});

describe("0446 no-show and late-cancellation fees stay untaxed for the pilot", () => {
  const feeAttempt = (s: Visit, reason: string, taxed: boolean) =>
    adminQuery(
      `insert into public.payment_charge_attempts
         (studio_id, charge_reason, client_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
          stripe_account_id, client_payment_method_id, card_authorization_signature_id, tax_settings_id, tax_date, subtotal_cents, tax_cents)
       select $1, $2, $3, $4, $5, $6, 'cad', 'ready', false, 'acct_synthetic_test',
          (select id from public.client_payment_methods where client_id = $3 and studio_id = $1 limit 1),
          (select id from public.client_consent_signatures where client_id = $3 and studio_id = $1 order by template_version desc limit 1),
          case when $7 then (select id from public.studio_tax_settings where studio_id = $1 order by version desc limit 1) end,
          case when $7 then '2027-01-15'::date end, case when $7 then 5000 end, case when $7 then 500 end
       returning id`,
      [s.studioId, reason, s.clientId, s.appointmentId, s.practitionerId, taxed ? 5500 : 5000, taxed]);

  it.each(["no_show_fee", "late_cancellation_fee"])("a %s cannot carry tax, even with both fee rule flags recorded on", async (reason) => {
    const s = await visit({ split: false });
    await collecting(s, { from: "2020-01-01" });
    const flags = await adminQuery(`select no_show_fee_taxed, late_cancellation_fee_taxed from public.studio_tax_settings where studio_id = $1 order by version desc limit 1`,
      [s.studioId]);
    expect(flags.rows[0]).toEqual({ no_show_fee_taxed: true, late_cancellation_fee_taxed: true });
    await expect(feeAttempt(s, reason, true)).rejects.toThrow(/payment_charge_attempts_fee_untaxed_check/);
    expect((await adminQuery(`select 1 from public.payment_charge_attempts where studio_id = $1`, [s.studioId])).rowCount).toBe(0);
  });
});

describe("0446 a studio's tax never applies to another studio's sale", () => {
  it("the computation refuses another studio's visit, and that studio's own bill stays untaxed", async () => {
    const a = await visit();
    await collecting(a, { from: "2020-01-01" });
    const b = await visit({ taxes: false });
    const cross = await adminQuery(`select * from public.studio_sale_tax($1, $2, 8000)`, [a.studioId, b.appointmentId]);
    expect(cross.rows).toEqual([expect.objectContaining({ result: "not_found", tax_cents: null, studio_tax_id: null })]);
    const other = await billed(b);
    expect(other.total_cents).toBe(8000);
    expect(taxCols(other)).toEqual(UNTAXED);
    expect(other.lines).toEqual([]);
  });
  it("a line cannot point at another studio's sale or tax, even when written directly", async () => {
    const a = await visit();
    const aTax = await collecting(a, { from: "2020-01-01" });
    const aBill = await billed(a);
    const b = await visit();
    const bTax = await collecting(b, { from: "2020-01-01" });
    const bBill = await billed(b);
    const write = (studio: string, sale: string, tax: string) =>
      adminQuery(
        `insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date,
           taxable_cents, tax_cents) values ($1, 'visit_bill', $2, null, $3, 'Studio tax', 10000, 'exclusive', '2027-01-15', 8000, 800)`,
        [studio, sale, tax]);
    await expect(write(a.studioId, bBill.id, aTax)).rejects.toThrow(/sale_tax_lines/);
    await expect(write(b.studioId, bBill.id, aTax)).rejects.toThrow(/sale_tax_lines_tax_fk|foreign key/);
    expect(await lines("visit_bill", bBill.id)).toHaveLength(1);
    expect((await lines("visit_bill", bBill.id))[0].studio_tax_id).toBe(bTax);
    expect(aBill.lines[0].studio_tax_id).toBe(aTax);
  });
  it("the owner reads only their own studio's lines", async () => {
    const a = await visit();
    await collecting(a, { from: "2020-01-01" });
    const aBill = await billed(a);
    const b = await visit();
    await collecting(b, { from: "2020-01-01" });
    await billed(b);
    const seen = await asOwner(a, (q) => q(`select studio_id, sale_id from public.sale_tax_lines`)).then((r) => r.rows);
    expect(seen).toEqual([{ studio_id: a.studioId, sale_id: aBill.id }]);
  });
});

describe("0446 a tax line is permanent, and a tax a sale used cannot be withdrawn", () => {
  it("a line is never edited or deleted, even by the service role", async () => {
    const s = await visit();
    await collecting(s, { from: "2020-01-01" });
    const b = await billed(s);
    for (const sql of [`update public.sale_tax_lines set tax_cents = 0 where sale_id = $1`, `delete from public.sale_tax_lines where sale_id = $1`]) {
      await expect(adminQuery(sql, [b.id])).rejects.toThrow(/sale_tax_lines: a tax line is never/);
    }
    for (const role of ["service_role", "authenticated"]) {
      const r = await adminQuery(`select has_table_privilege($1, 'public.sale_tax_lines', 'insert') or has_table_privilege($1, 'public.sale_tax_lines', 'update')
          or has_table_privilege($1, 'public.sale_tax_lines', 'delete') as w`, [role]);
      expect(r.rows[0].w, role).toBe(false);
    }
    expect((await lines("visit_bill", b.id)).map((l) => l.tax_cents)).toEqual([800]);
  });
  it("withdraw is refused with in_use once a sale references the tax, after the service has moved off it", async () => {
    const s = await visit();
    const tomorrow = (await adminQuery(`select to_char((now() at time zone 'America/Toronto')::date + 1, 'YYYY-MM-DD') as d`)).rows[0].d as string;
    await at(s, `${tomorrow}T17:00:00Z`);
    const tax = await collecting(s, { from: tomorrow });
    const b = await billed(s);
    expect(b.lines.map((l: Row) => l.studio_tax_id)).toEqual([tax]);
    expect(await choose(s, "exempt")).toBe("saved");
    expect(await withdraw(s, tax)).toBe("in_use");
    expect((await adminQuery(`select 1 from public.studio_taxes where id = $1`, [tax])).rowCount).toBe(1);
    await expect(adminQuery(`select set_config('hone.withdraw_studio_tax', '${tax}', true); delete from public.studio_taxes where id = '${tax}'`))
      .rejects.toThrow(/sale_tax_lines_tax_fk/);
  });
  it("a tax no sale used is still withdrawn", async () => {
    const s = await visit();
    const tomorrow = (await adminQuery(`select to_char((now() at time zone 'America/Toronto')::date + 1, 'YYYY-MM-DD') as d`)).rows[0].d as string;
    const tax = await createTax(s, 10000, tomorrow);
    expect(await withdraw(s, tax)).toBe("withdrawn");
  });
});

describe("0446 grants", () => {
  it("no client role can execute the computation; it runs only inside the definer commands", async () => {
    for (const fn of ["public.studio_sale_tax(uuid,uuid,integer)", "public.studio_sale_tax_from_collected(uuid,uuid,integer)"]) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        const r = await adminQuery(`select has_function_privilege($1, $2, 'execute') as x`, [role, fn]);
        expect(r.rows[0].x, `${fn} ${role}`).toBe(false);
      }
    }
  });
});
