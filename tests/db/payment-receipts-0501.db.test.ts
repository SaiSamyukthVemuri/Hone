import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, type SeededStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// Rows from pg are untyped; the assertions below pin their shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const created: string[] = [];

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

async function studio(attempt: "none" | "succeeded" = "none"): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt });
  created.push(s.studioId);
  return s;
}
const owner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;

async function extraVisit(s: PaymentScenario, days: number): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.appointments
       select (jsonb_populate_record(null::public.appointments, to_jsonb(a) || jsonb_build_object(
         'id', $2::uuid, 'starts_at', a.starts_at - make_interval(days => $3), 'ends_at', a.ends_at - make_interval(days => $3)))).*
       from public.appointments a where a.id = $1`,
    [s.appointmentId, id, days],
  );
  return id;
}
async function settle(s: PaymentScenario, appointmentId: string, method = "paid_cash", cents = 22500): Promise<string> {
  const r = method === "waived"
    ? await owner(s, (q) => q(`select * from public.waive_appointment_fee($1,$2,$3,null,false)`, [s.studioId, appointmentId, cents]))
    : await owner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,$3,$4,null,false)`, [s.studioId, appointmentId, method, cents]));
  expect(r.rows[0].result).toBe("recorded");
  const row = await adminQuery(`select id from public.appointment_settlements where appointment_id = $1 and superseded_at is null`, [appointmentId]);
  return row.rows[0].id as string;
}
const issue = (s: PaymentScenario, source: string, id: string) =>
  owner(s, (q) => q(`select * from public.issue_payment_receipt($1,$2,$3)`, [s.studioId, source, id])).then((r) => r.rows[0]);
const claim = (s: PaymentScenario, id: string) =>
  owner(s, (q) => q(`select public.claim_payment_receipt_send($1,'settlement',$2) r`, [s.studioId, id])).then((r) => r.rows[0].r as string);
const settleSend = (s: PaymentScenario, id: string, outcome: string, code: string | null = null) =>
  owner(s, (q) => q(`select public.settle_payment_receipt_send($1,'settlement',$2,$3,$4) r`, [s.studioId, id, outcome, code])).then((r) => r.rows[0].r as string);

describe("0501 receipt numbers: one per payment, short, sequential per studio", () => {
  it("issues 1 on the first call and returns the same number on every repeat", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    expect(await issue(s, "settlement", payment)).toMatchObject({ result: "issued", receipt_number: 1 });
    expect(await issue(s, "settlement", payment)).toMatchObject({ result: "existing", receipt_number: 1 });
    expect((await adminQuery(`select count(*)::int n from public.payment_receipts where studio_id = $1`, [s.studioId])).rows[0].n).toBe(1);
  });

  it("numbers a studio's payments 1, 2, 3 across every source, and another studio starts again at 1", async () => {
    const s = await studio("succeeded");
    const card = (await adminQuery(`select id from public.payment_charge_attempts where studio_id = $1 and status = 'succeeded'`, [s.studioId])).rows[0].id;
    const cash = await settle(s, await extraVisit(s, 7));
    const waiver = await settle(s, await extraVisit(s, 14), "waived", 22500);
    expect((await issue(s, "charge_attempt", card)).receipt_number).toBe(1);
    expect((await issue(s, "settlement", cash)).receipt_number).toBe(2);
    expect((await issue(s, "settlement", waiver)).receipt_number).toBe(3);
    const other = await studio();
    expect((await issue(other, "settlement", await settle(other, other.appointmentId))).receipt_number).toBe(1);
  });

  it("concurrent first calls for one payment converge on one number, and concurrent calls for distinct payments leave no gap or duplicate", async () => {
    const s = await studio();
    const payments = [await settle(s, s.appointmentId)];
    for (const days of [7, 14, 21]) payments.push(await settle(s, await extraVisit(s, days)));
    const same = await Promise.all([0, 1, 2, 3].map(() => issue(s, "settlement", payments[0])));
    expect(new Set(same.map((r) => r.receipt_number)).size).toBe(1);
    expect(same.filter((r) => r.result === "issued")).toHaveLength(1);
    const rest = await Promise.all(payments.slice(1).map((id) => issue(s, "settlement", id)));
    expect(rest.map((r) => r.receipt_number).sort()).toEqual([2, 3, 4]);
    const counter = await adminQuery(`select last_number from public.payment_receipt_counters where studio_id = $1`, [s.studioId]);
    expect(counter.rows[0].last_number).toBe(4);
  });

  it("an outstanding balance is never receipted, and no number is spent on it", async () => {
    const s = await studio();
    const owes = await settle(s, s.appointmentId, "still_owes");
    expect(await issue(s, "settlement", owes)).toMatchObject({ result: "not_eligible", receipt_number: null });
    expect(await issue(s, "settlement", randomUUID())).toMatchObject({ result: "not_eligible" });
    expect((await adminQuery(`select count(*)::int n from public.payment_receipt_counters where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
  });

  it("refuses another studio's payment: the number is scoped to the caller's own studio", async () => {
    const s = await studio();
    const other = await studio();
    const theirs = await settle(other, other.appointmentId);
    expect(await issue(s, "settlement", theirs)).toMatchObject({ result: "not_eligible" });
    await expect(owner(s, (q) => q(`select * from public.issue_payment_receipt($1,'settlement',$2)`, [other.studioId, theirs])))
      .rejects.toMatchObject({ code: expect.stringMatching(/^(42501|23514)$/) });
  });

  it("a number never changes and is never deleted, even by the table owner", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    await issue(s, "settlement", payment);
    await expect(adminQuery(`update public.payment_receipts set receipt_number = 99 where payment_id = $1`, [payment])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`delete from public.payment_receipts where payment_id = $1`, [payment])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0501 send claim: a receipt email goes out at most once at a time", () => {
  it("none -> sending -> sent, and a sent receipt is never claimed again", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    expect(await claim(s, payment)).toBe("not_issued");
    await issue(s, "settlement", payment);
    expect(await claim(s, payment)).toBe("claimed");
    expect(await claim(s, payment)).toBe("in_flight");
    expect(await settleSend(s, payment, "sent")).toBe("settled");
    expect(await claim(s, payment)).toBe("already_sent");
    expect(await settleSend(s, payment, "sent")).toBe("not_sending");
  });

  it("a failed send can be claimed again; a released claim returns to none; bad outcomes are refused", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    await issue(s, "settlement", payment);
    expect(await claim(s, payment)).toBe("claimed");
    expect(await settleSend(s, payment, "failed", "invalid_recipient")).toBe("settled");
    expect(await claim(s, payment)).toBe("claimed");
    expect(await settleSend(s, payment, "released")).toBe("settled");
    const row = (await adminQuery(`select send_status, send_claimed_at from public.payment_receipts where payment_id = $1`, [payment])).rows[0];
    expect(row).toEqual({ send_status: null, send_claimed_at: null });
    await expect(settleSend(s, payment, "failed")).rejects.toMatchObject({ code: "22023" });
    await expect(settleSend(s, payment, "delivered")).rejects.toMatchObject({ code: "22023" });
  });

  it("concurrent claims: exactly one wins", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    await issue(s, "settlement", payment);
    const answers = await Promise.all([0, 1, 2, 3].map(() => claim(s, payment)));
    expect(answers.filter((a) => a === "claimed")).toHaveLength(1);
    expect(answers.filter((a) => a === "in_flight")).toHaveLength(3);
  });
});

describe("0501 access: owners only, writes only through the commands", () => {
  it("a non-owner member cannot issue, claim or settle", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    const member = await seedMember({ studioId: s.studioId } as SeededStudio, "receipts");
    for (const sql of [
      `select * from public.issue_payment_receipt($1,'settlement',$2)`,
      `select public.claim_payment_receipt_send($1,'settlement',$2)`,
      `select public.settle_payment_receipt_send($1,'settlement',$2,'sent',null)`,
    ]) {
      await expect(asUser(member.userId, (q) => q(sql, [s.studioId, payment]))).rejects.toMatchObject({ code: "42501" });
    }
  });

  it.each(["anon", "service_role"] as const)("%s cannot execute any receipt command", async (role) => {
    const s = await studio();
    for (const sql of [
      `select * from public.issue_payment_receipt($1,'settlement',$2)`,
      `select public.claim_payment_receipt_send($1,'settlement',$2)`,
      `select public.settle_payment_receipt_send($1,'settlement',$2,'sent',null)`,
      `select public.payment_receipt_eligible($1,'settlement',$2)`,
    ]) {
      await expect(asRole(role, (q) => q(sql, [s.studioId, randomUUID()]))).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("owners read their own studio's receipts only, and nobody writes the tables directly", async () => {
    const s = await studio();
    const other = await studio();
    await issue(s, "settlement", await settle(s, s.appointmentId));
    expect((await owner(s, (q) => q(`select receipt_number from public.payment_receipts`))).rows).toEqual([{ receipt_number: 1 }]);
    expect((await owner(other, (q) => q(`select receipt_number from public.payment_receipts`))).rows).toEqual([]);
    await expect(owner(s, (q) => q(`insert into public.payment_receipts (studio_id, source, payment_id, receipt_number) values ($1,'settlement',$2,7)`, [s.studioId, randomUUID()])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(owner(s, (q) => q(`select * from public.payment_receipt_counters`))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("anon", (q) => q(`select * from public.payment_receipts`))).rejects.toMatchObject({ code: "42501" });
  });
});
