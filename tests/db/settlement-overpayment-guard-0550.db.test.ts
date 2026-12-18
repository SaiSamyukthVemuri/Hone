import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0550 (F27-04, Sam 17 Dec): while a visit is taxed, a plain settlement above the quote plus its tax is refused rather
// than booked as taxed revenue. Untaxed studios and exempt services record what was entered, as before. Synthetic only.

const ACTOR = randomUUID();
const EMAIL = "support@example.test";
const created: string[] = [];
type Visit = PaymentScenario & { serviceId: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;

async function visit(price = 6000): Promise<Visit> {
  const s = (await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: price },
  })) as Visit;
  created.push(s.studioId);
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'studio_taxes' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
  await adminQuery(`update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1`, [s.appointmentId]);
  return s;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

const asOwner = <T,>(s: Visit, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const one = (s: Visit, sql: string, params: unknown[]) => asOwner(s, (q) => q(sql, params)).then((r) => r.rows[0]);

async function collecting(s: Visit, choice: "named_tax" | "exempt" = "named_tax") {
  await one(s, `select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, "123456789RT0001"]);
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,$3)`,
    [s.studioId, ACTOR, EMAIL]);
  const tax = (await one(s, `select * from public.create_studio_tax($1,'HST',13000,'2020-01-01'::date,true)`, [s.studioId])).studio_tax_id;
  expect((await one(s, `select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax])).result).toBe("saved");
  expect((await one(s, `select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).result).toBe("on");
  if (choice === "exempt") {
    expect((await one(s, `select * from public.set_studio_tax_service_choice($1,$2,'exempt',null,null)`, [s.studioId, s.serviceId])).result).toBe("saved");
  }
}
const settle = (s: Visit, cents: number, method = "paid_cash") =>
  one(s, `select * from public.record_appointment_settlement($1,$2,$3,$4,null,false)`, [s.studioId, s.appointmentId, method, cents]);
const correct = (s: Visit, id: string, cents: number) =>
  one(s, `select * from public.supersede_appointment_settlement($1,$2,'paid_cash',$3,'typo',null,false)`, [s.studioId, id, cents]);
const live = (s: Visit) => adminQuery(
  `select id, amount_cents, subtotal_cents, tax_cents from public.appointment_settlements where appointment_id = $1 and superseded_at is null`,
  [s.appointmentId]).then((r) => r.rows);
const lines = (s: Visit) => adminQuery(`select count(*)::int n from public.sale_tax_lines where studio_id = $1`, [s.studioId]).then((r) => r.rows[0].n);

describe("0550: a taxed settlement above the quote plus its tax is refused (F27-04)", () => {
  it("quote 60.00 + 13% = 67.80; entering 70.00 is refused with nothing written", async () => {
    const s = await visit();
    await collecting(s);
    expect((await settle(s, 7000)).result).toBe("exceeds_taxed_total");
    expect(await live(s)).toEqual([]);
    expect(await lines(s)).toBe(0);
  });
  it("one cent over is refused; exactly 67.80 records 60.00 + 7.80; less is a part payment as today", async () => {
    const over = await visit();
    await collecting(over);
    expect((await settle(over, 6781)).result).toBe("exceeds_taxed_total");
    const exact = await visit();
    await collecting(exact);
    expect((await settle(exact, 6780)).result).toBe("recorded");
    expect(await live(exact)).toMatchObject([{ amount_cents: 6780, subtotal_cents: 6000, tax_cents: 780 }]);
    const part = await visit();
    await collecting(part);
    expect((await settle(part, 5000)).result).toBe("recorded");
  });
  it("still owes above the taxed total is refused too", async () => {
    const s = await visit();
    await collecting(s);
    expect((await settle(s, 7000, "still_owes")).result).toBe("exceeds_taxed_total");
  });
  it("a correction above the taxed total is refused and the recorded settlement stays in force", async () => {
    const s = await visit();
    await collecting(s);
    const first = await settle(s, 6780);
    expect(first.result).toBe("recorded");
    expect((await correct(s, first.settlement_id, 7000)).result).toBe("exceeds_taxed_total");
    expect(await live(s)).toMatchObject([{ id: first.settlement_id, amount_cents: 6780 }]);
    expect((await correct(s, first.settlement_id, 6000)).result).toBe("corrected");
  });
});

describe("0550: an adjusted settlement's correction is capped at the agreed fee, not the original quote", () => {
  const adjusted = (s: Visit) =>
    one(s, `select * from public.record_adjusted_appointment_settlement($1,$2,'paid_cash',7910,null,false,6000,7000,'Synthetic price')`,
      [s.studioId, s.appointmentId]);
  const recorrect = (s: Visit, id: string, cents: number) =>
    one(s, `select * from public.supersede_appointment_settlement($1,$2,'paid_e_transfer',$3,'method',null,false)`, [s.studioId, id, cents]);

  it("quote 60.00 adjusted to 70.00 at 13% records 79.10; a method correction keeping 79.10 is accepted", async () => {
    const s = await visit();
    await collecting(s);
    const first = await adjusted(s);
    expect(first.result).toBe("recorded");
    const fixed = await recorrect(s, first.settlement_id, 7910);
    expect(fixed.result).toBe("corrected");
    expect(await live(s)).toMatchObject([{ amount_cents: 7910, subtotal_cents: 7000, tax_cents: 910 }]);
  });
  it("one cent above the agreed fee plus its tax is still refused, and the adjusted settlement stays in force", async () => {
    const s = await visit();
    await collecting(s);
    const first = await adjusted(s);
    expect((await recorrect(s, first.settlement_id, 7911)).result).toBe("exceeds_taxed_total");
    expect(await live(s)).toMatchObject([{ id: first.settlement_id, amount_cents: 7910 }]);
  });
});

describe("0550 changes nothing where no tax is charged", () => {
  it("a studio not collecting tax records 70.00 on a 60.00 quote, as today", async () => {
    const s = await visit();
    expect((await settle(s, 7000)).result).toBe("recorded");
    expect(await live(s)).toMatchObject([{ amount_cents: 7000 }]);
  });
  it("an exempt service in a taxed studio records 70.00 with no tax, as today", async () => {
    const s = await visit();
    await collecting(s, "exempt");
    expect((await settle(s, 7000)).result).toBe("recorded");
    expect(await live(s)).toMatchObject([{ amount_cents: 7000, subtotal_cents: 7000, tax_cents: 0 }]);
  });
});
