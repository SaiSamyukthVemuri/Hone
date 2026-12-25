import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";

vi.mock("server-only", () => ({}));

// Books, Analytics and Statements add the first payment to its balance bill, and Books read only records that are not superseded.
// So the first payment must stay the live record for as long as the visit has a bill (0394, appointment_settlements_visit_bill_guard).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const created: string[] = [];
let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const owner = (s: PaymentScenario, sql: string, p: unknown[]) => asUser(s.practitionerUserId, ((q: Q) => q(sql, p)) as never).then((r) => (r as { rows: Row[] }).rows[0]!);
const correct = (s: PaymentScenario, id: string, method: string, cents: number) =>
  owner(s, "select * from public.supersede_appointment_settlement($1,$2,$3,$4,'synthetic correction',null,true)", [s.studioId, id, method, cents]);
const records = (s: PaymentScenario) => adminQuery("select to_jsonb(t) as t from public.appointment_settlements t where appointment_id = $1 order by id", [s.appointmentId]).then((r) => r.rows.map((x: Row) => x.t));
const liveBill = (s: PaymentScenario) => adminQuery("select total_cents, opening_settlement_id from public.visit_bills where appointment_id = $1 and superseded_at is null", [s.appointmentId]).then((r) => r.rows as Row[]);

async function firstPayment() {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 10000 } });
  created.push(s.studioId);
  const id = (await adminQuery(
    "insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id) values ($1,$2,'paid_cash',4000,'cad',10000,$3) returning id",
    [s.studioId, s.appointmentId, s.practitionerId])).rows[0].id as string;
  return { s, id };
}

type State = "unpaid" | "paid" | "voided" | "refunded" | "price reduced";
async function balance(s: PaymentScenario, state: State) {
  expect((await owner(s, "select * from public.ensure_visit_balance_bill($1,$2,6000,true)", [s.studioId, s.appointmentId])).result).toBe("created");
  if (state === "unpaid") return;
  const method = state === "voided" ? "paid_e_transfer" : "paid_cash";
  const later = await owner(s, "select * from public.record_visit_external_payment($1,$2,$3,6000,$4,null)", [s.studioId, s.appointmentId, method, randomUUID()]);
  expect(later.result).toBe("recorded");
  const payment = (await adminQuery("select id from public.visit_external_payments where appointment_id = $1", [s.appointmentId])).rows[0].id;
  if (state === "voided") expect((await owner(s, "select * from public.void_visit_external_payment($1,$2,'synthetic')", [s.studioId, payment])).result).toBe("voided");
  if (state === "refunded" || state === "price reduced")
    expect((await owner(s, "select * from public.request_payment_refund($1,$2,null,$3,1000,$4,'synthetic',$5)", [s.studioId, s.appointmentId, payment, state === "refunded" ? "payment_reversal" : "price_reduction", randomUUID()])).result).toBe("requested");
}

describe("the first payment stays the live record while its visit has a balance bill", () => {
  it("can be corrected before the bill exists", async () => {
    const { s, id } = await firstPayment();
    expect((await correct(s, id, "paid_cash", 5000)).result).toBe("corrected");
  });

  it.each(["unpaid", "paid", "voided", "refunded", "price reduced"] as const)("no correction replaces it: balance %s", async (state) => {
    const { s, id } = await firstPayment();
    await balance(s, state);
    const before = await records(s);
    expect(before).toMatchObject([{ id, superseded_at: null }]);
    for (const method of ["paid_cash", "paid_e_transfer", "paid_other_external"]) await expect(correct(s, id, method, 5000), method).rejects.toMatchObject({ code: "PY004" });
    for (const method of ["waived", "still_owes"]) expect(await correct(s, id, method, 10000).then((r) => r.result, () => "refused"), method).not.toBe("corrected");
    expect(await records(s)).toEqual(before);
    expect(await liveBill(s)).toEqual([{ total_cents: state === "price reduced" ? 5000 : 6000, opening_settlement_id: id }]);
  });

  it("cannot be retired without a replacement, not even by a direct write", async () => {
    const { s, id } = await firstPayment();
    await balance(s, "unpaid");
    const retire = "update public.appointment_settlements set superseded_at = now() where id = $1";
    await expect(asUser(s.practitionerUserId, ((q: Q) => q(retire, [id])) as never)).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", ((q: Q) => q(retire, [id])) as never)).rejects.toMatchObject({ code: "42501" });
    await expect(adminQuery(retire, [id])).rejects.toMatchObject({ code: "23514" });
    expect(await records(s)).toMatchObject([{ id, superseded_at: null }]);
  });
});
