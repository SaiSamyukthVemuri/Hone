import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0546 (D-4): a rate change is a new version of the same tax (HON-137). A visit is taxed at the version in effect on its
// visit date, even when it is billed, settled or charged after the change. A tax with no earlier version behaves exactly
// as before 0546. Synthetic studios only.

const ACTOR = randomUUID();
const EMAIL = "support@example.test";
const created: string[] = [];
type Visit = PaymentScenario & { serviceId: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;

async function visit(o: { split?: boolean; at: string }): Promise<Visit> {
  const s = (await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 8000 },
  })) as Visit;
  created.push(s.studioId);
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  for (const key of [...(o.split === false ? [] : ["split_payments"]), "studio_taxes"]) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1, $2) on conflict do nothing`, [key, s.studioId]);
  }
  await moveTo(s, o.at);
  return s;
}
const moveTo = (s: Visit, at: string) =>
  adminQuery(`update public.appointments set starts_at = $2::timestamptz, ends_at = $2::timestamptz + interval '1 hour' where id = $1`, [s.appointmentId, at]);
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key in ('split_payments', 'studio_taxes') and studio_id = any($1::uuid[])`, [created])
    .catch(() => undefined);
  await closePool();
});

const asOwner = <T,>(s: Visit, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const one = (s: Visit, sql: string, params: unknown[]) => asOwner(s, (q) => q(sql, params)).then((r) => r.rows[0]);
const createTax = (s: Visit, rate: number, from: string, label = "HST") =>
  one(s, `select * from public.create_studio_tax($1,$2,$3,$4::date,true)`, [s.studioId, label, rate, from]).then((r) => r.studio_tax_id as string);
const choose = (s: Visit, tax: string) =>
  one(s, `select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax]).then((r) => r.result as string);
const endTax = (s: Visit, id: string, to: string) =>
  one(s, `select * from public.end_studio_tax($1,$2,$3::date)`, [s.studioId, id, to]).then((r) => r.result as string);
const changeRate = (s: Visit, id: string, rate: number, from: string, confirmed = true) =>
  one(s, `select * from public.change_studio_tax_rate($1,$2,$3,$4::date,$5)`, [s.studioId, id, rate, from, confirmed]);

async function collecting(s: Visit, rate = 13000, from = "2022-01-01"): Promise<string> {
  await one(s, `select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, "123456789RT0001"]);
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,$3)`,
    [s.studioId, ACTOR, EMAIL]);
  const tax = await createTax(s, rate, from);
  expect(await choose(s, tax)).toBe("saved");
  expect((await one(s, `select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).result).toBe("on");
  return tax;
}

const billOf = async (s: Visit) => {
  const r = await one(s, `select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]);
  expect(r.result).toBe("created");
  const bill = (await adminQuery(`select id, subtotal_cents, tax_cents, total_cents from public.visit_bills where id = $1`, [r.bill_id])).rows[0];
  const lines = (await adminQuery(`select studio_tax_id, label, rate_milli_pct, tax_cents from public.sale_tax_lines where sale_kind = 'visit_bill' and sale_id = $1`,
    [bill.id])).rows;
  return { ...bill, lines };
};
const taxRow = (id: string) => adminQuery(`select * from public.studio_taxes where id = $1`, [id]).then((r) => r.rows[0] as Row);
const iso = (d: unknown) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : d);

describe("0546 change_studio_tax_rate makes the new rate a version of the old one", () => {
  it("ends the old rate the day before, adds the new one under the same name, and moves its services", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    const old = await collecting(s);
    const r = await changeRate(s, old, 15000, "2025-01-01");
    expect(r.result).toBe("changed");
    const next = r.studio_tax_id as string;
    expect(iso((await taxRow(old)).effective_to)).toBe("2024-12-31");
    expect(await taxRow(next)).toMatchObject({ label: "HST", rate_milli_pct: 15000, replaces_studio_tax_id: old, effective_to: null });
    expect(iso((await taxRow(next)).effective_from)).toBe("2025-01-01");
    const svc = await adminQuery(`select studio_tax_id from public.studio_tax_services where studio_id = $1 and service_id = $2`, [s.studioId, s.serviceId]);
    expect(svc.rows[0].studio_tax_id).toBe(next);
  });
  it("refuses an unconfirmed rate, a start on or before the old start, an ended tax and another studio's tax, writing nothing", async () => {
    const s = await visit({ at: "2027-01-15T17:00:00Z" });
    const old = await collecting(s);
    expect((await changeRate(s, old, 15000, "2025-01-01", false)).result).toBe("not_confirmed");
    expect((await changeRate(s, old, 15000, "2022-01-01")).result).toBe("invalid_input");
    expect((await changeRate(s, old, 0, "2025-01-01")).result).toBe("invalid_input");
    const other = await visit({ at: "2027-01-15T17:00:00Z" });
    const foreign = await collecting(other);
    expect((await changeRate(s, foreign, 15000, "2025-01-01")).result).toBe("not_found");
    expect(await endTax(s, old, "2024-12-31")).toBe("ended");
    expect((await changeRate(s, old, 15000, "2025-01-01")).result).toBe("already_ended");
    const rows = await adminQuery(`select count(*)::int n from public.studio_taxes where studio_id = $1`, [s.studioId]);
    expect(rows.rows[0].n).toBe(1);
  });
});

describe("0546 D-4: a visit is taxed at the version in effect on its visit date", () => {
  it("the 30 Dec 2024 visit billed after a 13% -> 15% change bills at 13%, with a line naming the 13% version", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    const old = await collecting(s);
    expect((await changeRate(s, old, 15000, "2025-01-01")).result).toBe("changed");
    const b = await billOf(s);
    expect(b).toMatchObject({ subtotal_cents: 8000, tax_cents: 1040, total_cents: 9040 });
    expect(b.lines).toEqual([{ studio_tax_id: old, label: "HST", rate_milli_pct: 13000, tax_cents: 1040 }]);
  });
  it("the same late checkout as a cash settlement splits 90.40 as 80.00 + 10.40", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z", split: false });
    const old = await collecting(s);
    expect((await changeRate(s, old, 15000, "2025-01-01")).result).toBe("changed");
    const r = await one(s, `select * from public.record_appointment_settlement($1,$2,'paid_cash',9040,null,false)`, [s.studioId, s.appointmentId]);
    expect(r.result).toBe("recorded");
    const row = (await adminQuery(`select subtotal_cents, tax_cents from public.appointment_settlements where id = $1`, [r.settlement_id])).rows[0];
    expect(row).toEqual({ subtotal_cents: 8000, tax_cents: 1040 });
  });
  it("the checkout shows the rate of the version in effect on the visit date", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    const old = await collecting(s);
    expect((await changeRate(s, old, 15000, "2025-01-01")).result).toBe("changed");
    const shown = await adminQuery(`select * from public.appointment_sale_tax_rate($1,$2)`, [s.studioId, s.appointmentId]);
    expect(shown.rows[0]).toMatchObject({ result: "assessed", label: "HST", rate_milli_pct: 13000 });
  });
  it("across two changes (13% -> 15% -> 14%) each visit date takes its own version", async () => {
    const s = await visit({ at: "2024-06-01T16:00:00Z" });
    const v1 = await collecting(s);
    const v2 = (await changeRate(s, v1, 15000, "2025-01-01")).studio_tax_id as string;
    expect((await changeRate(s, v2, 14000, "2026-01-01")).result).toBe("changed");
    const at = async (iso: string) => {
      await moveTo(s, iso);
      return (await adminQuery(`select tax_cents from public.studio_sale_tax($1,$2,8000)`, [s.studioId, s.appointmentId])).rows[0].tax_cents;
    };
    expect(await at("2021-12-31T17:00:00Z")).toBe(0);
    expect(await at("2024-06-01T16:00:00Z")).toBe(1040);
    expect(await at("2025-06-01T16:00:00Z")).toBe(1200);
    expect(await at("2026-06-01T16:00:00Z")).toBe(1120);
  });
});

describe("0546 a tax with no earlier version behaves exactly as before", () => {
  it("an ended tax with no replacement still applies to an earlier visit and not to a later one", async () => {
    const before = await visit({ at: "2024-12-30T17:00:00Z" });
    const t = await collecting(before);
    expect(await endTax(before, t, "2024-12-31")).toBe("ended");
    expect(await billOf(before)).toMatchObject({ tax_cents: 1040 });
    const after = await visit({ at: "2025-01-02T17:00:00Z" });
    const t2 = await collecting(after);
    expect(await endTax(after, t2, "2024-12-31")).toBe("ended");
    expect(await billOf(after)).toMatchObject({ tax_cents: 0, lines: [] });
  });
});

const billAttempt = (s: Visit) => one(s, `select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]);
const shownRate = (s: Visit) => adminQuery(`select * from public.appointment_sale_tax_rate($1,$2)`, [s.studioId, s.appointmentId]).then((r) => r.rows[0]);
const billCount = (s: Visit) =>
  adminQuery(`select count(*)::int n from public.visit_bills where appointment_id = $1`, [s.appointmentId]).then((r) => r.rows[0].n as number);
const forgetHistory = (s: Visit) => adminQuery(`delete from public.studio_tax_service_history where studio_id = $1`, [s.studioId]);

describe("0546 D-4 by hand: an owner stops a tax and creates a replacement", () => {
  it("Stop tax, New tax, choose it: the 30 Dec 2024 visit billed afterwards is taxed at the stopped 13% rate", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    const old = await collecting(s);
    expect(await endTax(s, old, "2024-12-31")).toBe("ended");
    const next = await createTax(s, 15000, "2025-01-01");
    expect(await choose(s, next)).toBe("saved");
    const b = await billOf(s);
    expect(b).toMatchObject({ subtotal_cents: 8000, tax_cents: 1040, total_cents: 9040 });
    expect(b.lines).toEqual([{ studio_tax_id: old, label: "HST", rate_milli_pct: 13000, tax_cents: 1040 }]);
  });
  it("the same hand path as a cash settlement splits 90.40 as 80.00 + 10.40", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z", split: false });
    const old = await collecting(s);
    const next = await createTax(s, 15000, "2025-01-01");
    expect(await endTax(s, old, "2024-12-31")).toBe("ended");
    expect(await choose(s, next)).toBe("saved");
    const r = await one(s, `select * from public.record_appointment_settlement($1,$2,'paid_cash',9040,null,false)`, [s.studioId, s.appointmentId]);
    expect(r.result).toBe("recorded");
    const row = (await adminQuery(`select subtotal_cents, tax_cents from public.appointment_settlements where id = $1`, [r.settlement_id])).rows[0];
    expect(row).toEqual({ subtotal_cents: 8000, tax_cents: 1040 });
  });
  it("a visit after the new tax started still takes the new rate", async () => {
    const s = await visit({ at: "2025-01-02T17:00:00Z" });
    const old = await collecting(s);
    expect(await endTax(s, old, "2024-12-31")).toBe("ended");
    expect(await choose(s, await createTax(s, 15000, "2025-01-01"))).toBe("saved");
    expect(await billOf(s)).toMatchObject({ tax_cents: 1200 });
  });
});

describe("0546 never a silent zero when the visit date needs a tax Hone cannot determine", () => {
  it("refuses, writing nothing, when the service's earlier tax was not recorded (a change made before 0546)", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    const old = await collecting(s);
    expect(await endTax(s, old, "2024-12-31")).toBe("ended");
    expect(await choose(s, await createTax(s, 15000, "2025-01-01"))).toBe("saved");
    await forgetHistory(s);
    expect((await billAttempt(s)).result).toBe("tax_unavailable");
    expect(await billCount(s)).toBe(0);
    expect((await shownRate(s)).result).toBe("tax_history_unknown");
  });
  it("refuses when the service was on two taxes that both covered the visit date", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    const a = await collecting(s);
    const c = await createTax(s, 5000, "2022-01-01", "PST");
    expect(await choose(s, c)).toBe("saved");
    expect(await endTax(s, a, "2024-12-31")).toBe("ended");
    expect(await endTax(s, c, "2024-12-31")).toBe("ended");
    expect(await choose(s, await createTax(s, 15000, "2025-01-01"))).toBe("saved");
    expect((await billAttempt(s)).result).toBe("tax_unavailable");
    expect((await shownRate(s)).result).toBe("tax_history_unknown");
  });
  it("refuses when another studio tax covered the visit date and this service's tax then is unknown", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    await collecting(s);
    const later = await createTax(s, 5000, "2025-01-01", "Later");
    expect(await choose(s, later)).toBe("saved");
    await forgetHistory(s);
    expect((await shownRate(s)).result).toBe("tax_history_unknown");
  });
  it("still bills $0 tax, as today, when no studio tax covered the visit date", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    await collecting(s, 13000, "2025-01-01");
    expect(await billOf(s)).toMatchObject({ tax_cents: 0, lines: [] });
  });
  it("still bills $0 tax, as today, for an exempt service", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    await collecting(s);
    expect((await one(s, `select * from public.set_studio_tax_service_choice($1,$2,'exempt',null,null)`, [s.studioId, s.serviceId])).result).toBe("saved");
    expect(await billOf(s)).toMatchObject({ tax_cents: 0, lines: [] });
  });
});

describe("0546 a service given a superseded rate still follows the scheduled change", () => {
  it("a service set to the old rate after a future change was scheduled is taxed at the new rate once it starts", async () => {
    const s = await visit({ at: "2027-03-15T16:00:00Z" });
    const old = await collecting(s);
    const next = (await changeRate(s, old, 15000, "2027-03-01")).studio_tax_id as string;
    expect(await choose(s, old)).toBe("saved");
    const b = await billOf(s);
    expect(b).toMatchObject({ subtotal_cents: 8000, tax_cents: 1200, total_cents: 9200 });
    expect(b.lines).toEqual([{ studio_tax_id: next, label: "HST", rate_milli_pct: 15000, tax_cents: 1200 }]);
  });
  it("a visit before the change on that service still takes the old rate", async () => {
    const s = await visit({ at: "2027-02-15T17:00:00Z" });
    const old = await collecting(s);
    await changeRate(s, old, 15000, "2027-03-01");
    expect(await choose(s, old)).toBe("saved");
    expect(await billOf(s)).toMatchObject({ tax_cents: 1040, lines: [{ studio_tax_id: old, rate_milli_pct: 13000 }] });
  });
});

describe("0546 an exempt period is never billed at a tax the service had before it", () => {
  it("taxed, then Not taxed, then a new tax that starts after the visit: refuses rather than charging the first tax", async () => {
    const s = await visit({ at: "2024-12-30T17:00:00Z" });
    await collecting(s);
    expect((await one(s, `select * from public.set_studio_tax_service_choice($1,$2,'exempt',null,null)`, [s.studioId, s.serviceId])).result).toBe("saved");
    expect(await choose(s, await createTax(s, 15000, "2025-01-01", "Later"))).toBe("saved");
    expect((await billAttempt(s)).result).toBe("tax_unavailable");
    expect(await billCount(s)).toBe(0);
    expect((await shownRate(s)).result).toBe("tax_history_unknown");
  });
});

describe("0546 the service tax history", () => {
  it("records each named tax a service is given, including a rate change, and is never edited", async () => {
    const s = await visit({ at: "2027-01-15T17:00:00Z" });
    const old = await collecting(s);
    const next = (await changeRate(s, old, 15000, "2025-01-01")).studio_tax_id as string;
    const rows = await adminQuery(`select studio_tax_id from public.studio_tax_service_history where studio_id = $1 and service_id = $2 order by recorded_at, id`,
      [s.studioId, s.serviceId]);
    expect(rows.rows.map((r) => r.studio_tax_id)).toEqual([old, next]);
    await expect(adminQuery(`update public.studio_tax_service_history set studio_tax_id = $2 where studio_id = $1`, [s.studioId, old]))
      .rejects.toThrow(/never edited/);
  });
  it("no signed-in user or service role can read or write it", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      const ok = await asRole(role, (q) => q(`select has_table_privilege($1, 'public.studio_tax_service_history', 'select,insert,update,delete') ok`, [role]));
      expect(ok.rows[0].ok).toBe(false);
    }
  });
});

describe("0546 the version link is fixed and stays in the studio", () => {
  it("cannot be set, changed or cleared after the tax is created, even by the service role", async () => {
    const s = await visit({ at: "2027-01-15T17:00:00Z" });
    const old = await collecting(s);
    const next = (await changeRate(s, old, 15000, "2025-01-01")).studio_tax_id as string;
    await expect(adminQuery(`update public.studio_taxes set replaces_studio_tax_id = null where id = $1`, [next])).rejects.toThrow(/never edited/);
    const lone = await createTax(s, 5000, "2027-06-01", "Other");
    await expect(adminQuery(`update public.studio_taxes set replaces_studio_tax_id = $2 where id = $1`, [lone, old])).rejects.toThrow(/never edited/);
  });
  it("cannot point at another studio's tax, at itself, or at a tax another version already replaces", async () => {
    const s = await visit({ at: "2027-01-15T17:00:00Z" });
    const old = await collecting(s);
    const o = await visit({ at: "2027-01-15T17:00:00Z" });
    const foreign = await collecting(o);
    const insert = (replaces: string, id: string = randomUUID()) => adminQuery(
      `insert into public.studio_taxes (id, studio_id, label, rate_milli_pct, effective_from, created_by_practitioner_id,
         rate_confirmed_by_practitioner_id, rate_confirmed_at, replaces_studio_tax_id)
       select $3, $1, 'HST', 15000, '2030-01-01', p.id, p.id, now(), $2 from public.practitioners p where p.studio_id = $1 limit 1`,
      [s.studioId, replaces, id]);
    await expect(insert(foreign)).rejects.toThrow(/studio_taxes_replaces_fk/);
    const self = randomUUID();
    await expect(insert(self, self)).rejects.toThrow(/studio_taxes_replaces/);
    expect((await changeRate(s, old, 15000, "2025-01-01")).result).toBe("changed");
    await expect(insert(old)).rejects.toThrow(/studio_taxes_replaces_key/);
  });
  it("deleting a studio still removes all its tax versions", async () => {
    const s = await visit({ at: "2027-01-15T17:00:00Z" });
    const old = await collecting(s);
    expect((await changeRate(s, old, 15000, "2025-01-01")).result).toBe("changed");
    await cleanupPaymentScenario(s.studioId);
    expect((await adminQuery(`select count(*)::int n from public.studio_taxes where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
  });
});

describe("0546 who can call change_studio_tax_rate", () => {
  it("authenticated only: anon and service_role cannot execute it", async () => {
    const can = (role: "anon" | "authenticated" | "service_role") => asRole(role, (q) =>
      q(`select has_function_privilege($1, 'public.change_studio_tax_rate(uuid,uuid,integer,date,boolean)', 'execute') ok`, [role]))
      .then((r) => r.rows[0].ok);
    expect(await can("anon")).toBe(false);
    expect(await can("service_role")).toBe(false);
    expect(await can("authenticated")).toBe(true);
  });
});
