import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { draftStatement, openBook, statementLines, totals, type Source } from "@/lib/commissions/book";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";

vi.mock("server-only", () => ({}));

// 0620 and 0621 were written before the balance bill (0622). Both are used here through the owner's own commands.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const FEE = 10000;
const created: string[] = [];
let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key in ('commissions','studio_taxes') and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const call = async (s: PaymentScenario, sql: string, params: unknown[]): Promise<Row> => (await asUser(s.practitionerUserId, (q) => q(`select * from ${sql}`, params))).rows[0] as Row;
const word = async (s: PaymentScenario, sql: string, params: unknown[]) => Object.values(await call(s, sql, params))[0];
const settle = async (s: PaymentScenario, cents: number) =>
  (await adminQuery(`insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id) values ($1,$2,'paid_cash',$3,'cad',$4,$5) returning id`,
    [s.studioId, s.appointmentId, cents, FEE, s.practitionerId])).rows[0].id as string;
const pay = (s: PaymentScenario, method: string, cents: number) => call(s, "public.record_visit_external_payment($1,$2,$3,$4,$5,null)", [s.studioId, s.appointmentId, method, cents, randomUUID()]);
const correct = (s: PaymentScenario, payment: string, cents: number) => call(s, "public.correct_visit_payment($1,$2,$3,'paid_cash',$4,'typed wrong',$5)", [s.studioId, s.appointmentId, payment, cents, randomUUID()]);
const read = async (s: PaymentScenario) => (await call(s, "public.commission_source($1,true) as source", [s.studioId])).source as Source;
const sums = async (s: PaymentScenario) => {
  const src = await read(s);
  const t = totals(src, openBook(src), "cad", null);
  return { counted: t.qualifying, commission: t.commission, pending: t.pending };
};
async function visit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: FEE } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'commissions' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('commissions', $1) on conflict do nothing`, [s.studioId]);
  expect(await word(s, "public.save_commission_settings($1,0,true,'2026-01-01','month','2024-01-01',false)", [s.studioId])).toBe("saved");
  const rules = JSON.stringify([{ id: "all", for: { all: true }, pay: { type: "percent", bps: 4000 } }]);
  expect(await word(s, "public.add_commission_agreement($1,$2,1,'2026-01-01',null,$3::jsonb,false,$4)", [s.studioId, s.practitionerId, rules, randomUUID()])).toBe("saved");
  return s;
}
const ensure = async (s: PaymentScenario, seen: number) => expect((await call(s, "public.ensure_visit_balance_bill($1,$2,$3,true)", [s.studioId, s.appointmentId, seen])).result).toBe("created");

describe("commissions follow part payments, balances, corrections and refunds", () => {
  it("counts the first payment and the balance once each, and a waiting transfer only when it is confirmed", async () => {
    const s = await visit();
    await settle(s, 4000);
    expect(await sums(s)).toMatchObject({ counted: 4000, commission: 1600 });
    await ensure(s, 6000);
    expect(await sums(s)).toMatchObject({ counted: 4000, commission: 1600 });
    expect((await pay(s, "paid_cash", 2500)).result).toBe("recorded");
    const transfer = await pay(s, "paid_e_transfer", 3500);
    expect(await sums(s)).toMatchObject({ counted: 6500, commission: 2600, pending: 1400 });
    expect((await call(s, "public.confirm_visit_external_payment($1,$2)", [s.studioId, transfer.payment_id])).result).toBe("confirmed");
    expect(await sums(s)).toMatchObject({ counted: FEE, commission: 4000, pending: 0 });
  });

  it("moves by the difference when either payment is corrected, and by the refund when money goes back", async () => {
    const s = await visit();
    const first = await settle(s, 4000);
    await ensure(s, 6000);
    const later = (await pay(s, "paid_cash", 5000)).payment_id as string;
    expect((await correct(s, first, 3000)).result).toBe("corrected");
    expect(await sums(s)).toMatchObject({ counted: 8000, commission: 3200 });
    const fixed = await correct(s, later, 4500);
    expect(fixed.result).toBe("corrected");
    expect(await sums(s)).toMatchObject({ counted: 7500, commission: 3000 });
    const back = await call(s, "public.request_payment_refund($1,$2,null,$3,500,'payment_reversal','synthetic refund',$4)", [s.studioId, s.appointmentId, fixed.payment_id, randomUUID()]);
    expect(back.result).toBe("requested");
    expect(await sums(s)).toMatchObject({ counted: 7000, commission: 2800 });
  });

  it("leaves the tax of both parts out", async () => {
    const s = await visit();
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
    await adminQuery(`update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1`, [s.appointmentId]);
    await call(s, "public.set_studio_tax_settings($1,0,'123456789RT0001','2020-01-01'::date)", [s.studioId]);
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,'support@example.test')`, [s.studioId, randomUUID()]);
    const tax = (await call(s, "public.create_studio_tax($1,'Studio tax',13000,'2027-01-01'::date,true)", [s.studioId])).studio_tax_id;
    await call(s, "public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')", [s.studioId, s.serviceId, tax]);
    expect((await call(s, "public.set_studio_tax_collection($1,2,true)", [s.studioId])).result).toBe("on");
    await call(s, "public.record_appointment_settlement($1,$2,'paid_cash',5000,null,true)", [s.studioId, s.appointmentId]);
    expect(await sums(s)).toMatchObject({ counted: 4425 });
    await ensure(s, 6300);
    await pay(s, "paid_cash", 6300);
    expect(await sums(s)).toMatchObject({ counted: FEE, commission: 4000 });
  });

  it("a final statement stays as it is, and the correction of a payment in it goes to the next one", async () => {
    const s = await visit();
    await settle(s, 4000);
    await ensure(s, 6000);
    const later = (await pay(s, "paid_cash", 6000)).payment_id as string;
    const src = await read(s);
    const period = { start: `${src.today.slice(0, 7)}-01`, end: src.today };
    const d = draftStatement(src, openBook(src), s.practitionerId, "cad", period);
    expect(d.due).toBe(4000);
    const done = await call(s, "public.finalize_commission_statement($1,$2,'cad',$3,$4,true,$5,$6::jsonb,$7)", [s.studioId, s.practitionerId, d.period.start, d.period.end, src.fingerprint, JSON.stringify(statementLines(d)), randomUUID()]);
    expect(done.result).toBe("finalized");
    expect((await correct(s, later, 1000)).result).toBe("corrected");
    const after = await read(s);
    const book = openBook(after);
    expect(after.statements[0].due_cents).toBe(4000);
    const open = book.entries.filter((e) => e.statement === null);
    expect(open.map((e) => e.kind)).toEqual(["correction", "correction"]);
    expect(open.reduce((n, e) => n + e.amount, 0)).toBe(-2000);
    expect(totals(after, book, "cad", null).commission).toBe(2000);
  });
});
