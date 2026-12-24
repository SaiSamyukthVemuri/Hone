import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { saleTaxBreakdown } from "@/lib/billing/tax/sale-tax-rate";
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

async function visit(o: { taxes?: boolean; price?: number; at?: string } = {}): Promise<Visit> {
  const s = (await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: o.price ?? 8000 },
  })) as Visit;
  created.push(s.studioId);
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  if (o.taxes !== false) {
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
  }
  await adminQuery(`update public.appointments set starts_at = $2::timestamptz, ends_at = $2::timestamptz + interval '1 hour' where id = $1`,
    [s.appointmentId, o.at ?? "2027-01-15T17:00:00Z"]);
  return s;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key in ('studio_taxes', 'split_payments') and studio_id = any($1::uuid[])`, [created])
    .catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const asOwner = <T,>(s: Visit, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;

async function collecting(s: Visit, rate = 10000, from = "2027-01-01"): Promise<string> {
  await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,$3)`,
    [s.studioId, ACTOR, EMAIL]);
  const tax = await asOwner(s, (q) => q(`select * from public.create_studio_tax($1,$2,$3,$4::date,true)`, [s.studioId, "HST", rate, from]))
    .then((r) => r.rows[0].studio_tax_id as string);
  const chose = await asOwner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax]));
  expect(chose.rows[0].result).toBe("saved");
  const on = await asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId]));
  expect(on.rows[0].result).toBe("on");
  return tax;
}

async function prepare(s: Visit, subtotal: number, appointmentId: string | null = s.appointmentId): Promise<Row> {
  const r = await adminQuery(
    `select * from public.create_taxed_session_charge_attempt($1,$2,$3,$4,$5,$6,'cad',
       (select id from public.client_payment_methods where client_id = $2 and studio_id = $1 limit 1),
       (select id from public.client_consent_signatures where client_id = $2 and studio_id = $1 order by template_version desc limit 1),
       'acct_test','cus_test','pm_test',false,null)`,
    [s.studioId, s.clientId, appointmentId, s.sessionId, s.practitionerId, subtotal],
  );
  return r.rows[0];
}
const attempt = (id: string) => adminQuery(`select * from public.payment_charge_attempts where id = $1`, [id]).then((r) => r.rows[0] as Row);
const attemptsFor = (s: Visit) => adminQuery(`select count(*)::int as n from public.payment_charge_attempts where studio_id = $1`, [s.studioId]).then((r) => r.rows[0].n as number);
const lines = (id: string) => adminQuery(`select * from public.sale_tax_lines where sale_kind = 'charge_attempt' and sale_id = $1`, [id]).then((r) => r.rows as Row[]);
const rateFor = (s: Visit) => adminQuery(`select * from public.appointment_sale_tax_rate($1,$2)`, [s.studioId, s.appointmentId]).then((r) => r.rows[0] as Row);

describe("0460 the single card payment is taxed when it is prepared", () => {
  it("an $80 visit at 10% prepares an $88.00 charge: $80.00 before tax, $8.00 tax, and one tax line", async () => {
    const s = await visit();
    const tax = await collecting(s);
    const r = await prepare(s, 8000);
    expect(r).toMatchObject({ result: "created", subtotal_cents: 8000, tax_cents: 800, amount_cents: 8800 });
    const a = await attempt(r.attempt_id);
    expect(a).toMatchObject({ charge_reason: "session_payment", status: "ready", amount_cents: 8800, subtotal_cents: 8000, tax_cents: 800 });
    expect(a.tax_settings_id).not.toBeNull();
    const l = await lines(a.id);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ studio_tax_id: tax, label: "HST", rate_milli_pct: 10000, pricing_mode: "exclusive", taxable_cents: 8000, tax_cents: 800 });
  });

  it("an adjusted price is the price before tax: $70.00 prepares $77.00", async () => {
    const s = await visit();
    await collecting(s);
    const r = await prepare(s, 7000);
    expect(r).toMatchObject({ result: "created", subtotal_cents: 7000, tax_cents: 700, amount_cents: 7700 });
  });

  it("card and cash collect the same taxed total, split the same way", async () => {
    const s = await visit();
    await collecting(s);
    const card = await attempt((await prepare(s, 8000)).attempt_id);
    const t = await visit();
    await collecting(t);
    const cash = await asOwner(t, (q) => q(`select * from public.record_appointment_settlement($1,$2,'paid_cash',8800,null,false)`, [t.studioId, t.appointmentId]));
    expect(cash.rows[0].result).toBe("recorded");
    const row = await adminQuery(`select * from public.appointment_settlements where appointment_id = $1 and superseded_at is null`, [t.appointmentId]);
    expect({ amount: row.rows[0].amount_cents, subtotal: row.rows[0].subtotal_cents, tax: row.rows[0].tax_cents })
      .toEqual({ amount: card.amount_cents, subtotal: card.subtotal_cents, tax: card.tax_cents });
  });

  it("accepts exactly what the settlement form sends: adjusted $70 paid as $77, still owed $77 and still owed $88", async () => {
    const cases: Array<[string, string, { amount: number; subtotal: number; tax: number }]> = [
      ["adjusted paid", `select * from public.record_adjusted_appointment_settlement($1,$2,'paid_cash',7700,null,false,8000,7000,'Synthetic price')`,
        { amount: 7700, subtotal: 7000, tax: 700 }],
      ["adjusted owed", `select * from public.record_adjusted_appointment_settlement($1,$2,'still_owes',7700,null,false,8000,7000,'Synthetic price')`,
        { amount: 7700, subtotal: 7000, tax: 700 }],
      ["owed", `select * from public.record_appointment_settlement($1,$2,'still_owes',8800,null,false)`, { amount: 8800, subtotal: 8000, tax: 800 }],
    ];
    for (const [name, sql, want] of cases) {
      const t = await visit();
      await collecting(t);
      const r = await asOwner(t, (q) => q(sql, [t.studioId, t.appointmentId]));
      expect(r.rows[0].result, name).toBe("recorded");
      const row = (await adminQuery(`select * from public.appointment_settlements where id = $1`, [r.rows[0].settlement_id])).rows[0];
      expect({ amount: row.amount_cents, subtotal: row.subtotal_cents, tax: row.tax_cents }, name).toEqual(want);
    }
  });

  it("a taxed still-owed $88 collected by card from its recorded $80 subtotal is one $88 charge, taxed once; a second is refused", async () => {
    const s = await visit();
    await collecting(s);
    const owed = await asOwner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,'still_owes',8800,null,false)`, [s.studioId, s.appointmentId]));
    expect(owed.rows[0].result).toBe("recorded");
    const row = (await adminQuery(`select * from public.appointment_settlements where id = $1`, [owed.rows[0].settlement_id])).rows[0];
    expect({ amount: row.amount_cents, subtotal: row.subtotal_cents, tax: row.tax_cents }).toEqual({ amount: 8800, subtotal: 8000, tax: 800 });
    const r = await prepare(s, row.subtotal_cents);
    expect(r).toMatchObject({ result: "created", subtotal_cents: 8000, tax_cents: 800, amount_cents: 8800 });
    expect(await lines(r.attempt_id)).toHaveLength(1);
    await expect(prepare(s, row.subtotal_cents)).rejects.toMatchObject({ code: "23505" });
    expect(await attemptsFor(s)).toBe(1);
  });

  it("refuses more than the still-owed balance before tax, so a request carrying the taxed $88 cannot be taxed again", async () => {
    const s = await visit();
    await collecting(s);
    const owed = await asOwner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,'still_owes',8800,null,false)`, [s.studioId, s.appointmentId]));
    expect(owed.rows[0].result).toBe("recorded");
    expect(await prepare(s, 8800)).toMatchObject({ result: "exceeds_owed_balance", attempt_id: null });
    expect(await prepare(s, 8001)).toMatchObject({ result: "exceeds_owed_balance", attempt_id: null });
    expect(await attemptsFor(s)).toBe(0);
    expect((await adminQuery(`select count(*)::int as n from public.sale_tax_lines where studio_id = $1 and sale_kind = 'charge_attempt'`, [s.studioId])).rows[0].n).toBe(0);
    expect(await prepare(s, 8000)).toMatchObject({ result: "created", amount_cents: 8800 });
  });

  it("refuses a billed visit, writing nothing: the bill already records the tax and takes the card as a split payment", async () => {
    const s = await visit();
    await collecting(s);
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
    const bill = await asOwner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
    expect(bill.rows[0].result).toBe("created");
    const taxLines = () => adminQuery(`select sale_kind, tax_cents from public.sale_tax_lines where studio_id = $1 order by sale_kind`, [s.studioId]).then((r) => r.rows);
    expect(await taxLines()).toEqual([{ sale_kind: "visit_bill", tax_cents: 800 }]);
    expect(await prepare(s, 8000)).toMatchObject({ result: "visit_billed", attempt_id: null });
    expect(await attemptsFor(s)).toBe(0);
    expect(await taxLines()).toEqual([{ sale_kind: "visit_bill", tax_cents: 800 }]);
  });

  it("a visit before the tax starts is assessed with no tax and no line", async () => {
    const s = await visit({ at: "2026-12-31T17:00:00Z" });
    await collecting(s, 10000, "2027-01-01");
    const r = await prepare(s, 8000);
    expect(r).toMatchObject({ result: "created", subtotal_cents: 8000, tax_cents: 0, amount_cents: 8000 });
    expect(await lines(r.attempt_id)).toEqual([]);
    expect((await attempt(r.attempt_id)).tax_settings_id).not.toBeNull();
  });

  it("with tax off it writes an untaxed attempt, exactly the direct insert's shape", async () => {
    const s = await visit({ taxes: false });
    const r = await prepare(s, 8000);
    expect(r).toMatchObject({ result: "created", amount_cents: 8000 });
    const a = await attempt(r.attempt_id);
    expect({ amount: a.amount_cents, settings: a.tax_settings_id, date: a.tax_date, subtotal: a.subtotal_cents, tax: a.tax_cents })
      .toEqual({ amount: 8000, settings: null, date: null, subtotal: null, tax: null });
    expect(await lines(a.id)).toEqual([]);
  });

  it("refuses, writing nothing, for a studio with no time zone", async () => {
    const s = await visit();
    await collecting(s);
    await adminQuery(`update public.studios set timezone = null where id = $1`, [s.studioId]);
    expect((await prepare(s, 8000)).result).toBe("tax_timezone_missing");
    expect(await attemptsFor(s)).toBe(0);
  });

  it("refuses, writing nothing, without a visit or with another studio's visit", async () => {
    const s = await visit();
    await collecting(s);
    const other = await visit();
    expect((await prepare(s, 8000, null)).result).toBe("tax_unavailable");
    expect((await prepare(s, 8000, other.appointmentId)).result).toBe("tax_unavailable");
    expect(await attemptsFor(s)).toBe(0);
  });

  it("refuses a taxed total above the ceiling, writing nothing", async () => {
    const s = await visit({ price: 95000000 });
    await collecting(s);
    expect((await prepare(s, 95000000)).result).toBe("amount_too_large");
    expect(await attemptsFor(s)).toBe(0);
  });

  it("a second ready attempt for the session is refused as a duplicate", async () => {
    const s = await visit();
    await collecting(s);
    expect((await prepare(s, 8000)).result).toBe("created");
    await expect(prepare(s, 8000)).rejects.toMatchObject({ code: "23505" });
  });
});

describe("0460 the rate the checkout shows", () => {
  it("is the rate and label of the visit's named tax", async () => {
    const s = await visit();
    await collecting(s, 13000);
    expect(await rateFor(s)).toEqual({ result: "assessed", label: "HST", rate_milli_pct: 13000 });
  });

  it("is off while the studio's tax is off", async () => {
    const s = await visit({ taxes: false });
    expect((await rateFor(s)).result).toBe("off");
  });

  it("gives the same cents as the database for every rounding edge", async () => {
    for (const rate of [10000, 13000, 9975, 5000]) {
      const s = await visit();
      await collecting(s, rate);
      for (const subtotal of [1, 4, 5, 15, 25, 99, 4999, 12345, 200000]) {
        const db = await adminQuery(`select tax_cents from public.studio_sale_tax($1,$2,$3)`, [s.studioId, s.appointmentId, subtotal]);
        const shown = saleTaxBreakdown(subtotal, { kind: "taxed", label: "HST", rateMilliPct: rate });
        expect(shown.taxCents, `${subtotal} at ${rate}`).toBe(db.rows[0].tax_cents);
      }
    }
  });
});

describe("0460 who can call it", () => {
  const FNS = [
    "public.appointment_sale_tax_rate(uuid,uuid)",
    "public.create_taxed_session_charge_attempt(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text)",
  ];
  it("only service_role", async () => {
    for (const f of FNS) {
      for (const role of ["anon", "authenticated"] as const) {
        const r = await asRole(role, (q) => q(`select has_function_privilege($1, 'execute') as ok`, [f]));
        expect(r.rows[0].ok, `${role} ${f}`).toBe(false);
      }
      const r = await asRole("service_role", (q) => q(`select has_function_privilege($1, 'execute') as ok`, [f]));
      expect(r.rows[0].ok, f).toBe(true);
    }
  });
});
