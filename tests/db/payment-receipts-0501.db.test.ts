import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, type SeededStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";

// Rows from pg are untyped; the assertions below pin their shape.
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
      `select public.payment_receipt_snapshot($1,'settlement',$2)`,
      `select * from public.payment_receipt_issue_core($1,'settlement',$2)`,
      `select public.payment_receipt_refunds($1,'settlement',$2)`,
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

async function taxedStudio(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({
    appointmentStatus: "completed", withSession: true, attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 8000 },
  });
  created.push(s.studioId);
  const serviceId = (s as PaymentScenario & { serviceId: string }).serviceId;
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, serviceId]);
  for (const key of ["split_payments", "studio_taxes"]) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1, $2) on conflict do nothing`, [key, s.studioId]);
  }
  await adminQuery(`update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1`, [s.appointmentId]);
  await owner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,'123456789RT0001','2020-01-01'::date)`, [s.studioId]));
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,'support@example.test')`,
    [s.studioId, randomUUID()]);
  const tax = await owner(s, (q) => q(`select * from public.create_studio_tax($1,'hst',13000,'2027-01-01'::date,true)`, [s.studioId])).then((r) => r.rows[0].studio_tax_id);
  await owner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, serviceId, tax]));
  await owner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId]));
  return s;
}

describe("0501 frozen snapshot: an issued receipt never changes", () => {
  it("captures money, tax lines, registration, dates, service, client and studio at issue, and later edits never reach it", async () => {
    const s = await taxedStudio();
    const payment = await settle(s, s.appointmentId, "paid_cash", 9040);
    const first = await issue(s, "settlement", payment);
    expect(first.result).toBe("issued");
    expect(first.snapshot).toMatchObject({
      v: "1", source: "settlement", method: "paid_cash", currency: "cad", amount_paid_cents: 9040, waived_cents: null,
      subtotal_cents: 8000, tax_cents: 1040, tax_registration: "123456789RT0001",
      tax_lines: [{ label: "hst", rate_milli_pct: 13000, tax_cents: 1040 }],
      appointment_id: s.appointmentId, service_name: "Synthetic service",
    });
    expect(Date.parse(first.snapshot.appointment_starts_at)).toBe(Date.parse("2027-01-15T17:00:00Z"));
    expect(first.snapshot.studio.timezone).toBe("America/Toronto");

    await adminQuery(`update public.studios set name = 'Renamed', address = 'Moved' where id = $1`, [s.studioId]);
    await adminQuery(`update public.services set name = 'Renamed service' where studio_id = $1`, [s.studioId]);
    await adminQuery(`update public.clients set name = 'Renamed client' where studio_id = $1`, [s.studioId]);
    const again = await issue(s, "settlement", payment);
    expect(again.result).toBe("existing");
    expect(again.snapshot).toEqual(first.snapshot);
    await expect(adminQuery(`update public.payment_receipts set snapshot = snapshot || '{"amount_paid_cents":1}' where payment_id = $1`, [payment]))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("a card charge with no appointment still gets a receipt, frozen from its own client", async () => {
    const s = await studio("succeeded");
    const card = (await adminQuery(`select id from public.payment_charge_attempts where studio_id = $1 and status = 'succeeded'`, [s.studioId])).rows[0].id;
    await adminQuery(`update public.payment_charge_attempts set appointment_id = null where id = $1`, [card]);
    const issued = await issue(s, "charge_attempt", card);
    expect(issued).toMatchObject({ result: "issued", receipt_number: 1 });
    expect(issued.snapshot).toMatchObject({ method: "card", client_id: s.clientId, appointment_id: null, appointment_starts_at: null });
  });

  it("a waiver is frozen as the amount waived and $0.00 collected, with no tax", async () => {
    const s = await studio();
    const waiver = await settle(s, s.appointmentId, "waived", 8000);
    expect((await issue(s, "settlement", waiver)).snapshot).toMatchObject({
      method: "waived", amount_paid_cents: 0, waived_cents: 8000, tax_cents: null, subtotal_cents: null, tax_lines: [],
    });
  });

  it("a waiver freezes the visit's own fee, so a part waiver keeps its remaining balance, and a payment carries no fee", async () => {
    const priced = async () => {
      const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none",
        bookedService: { name: "Synthetic service", priceCents: 8000 } });
      created.push(s.studioId);
      return s;
    };
    const part = await priced();
    expect((await issue(part, "settlement", await settle(part, part.appointmentId, "waived", 5000))).snapshot)
      .toMatchObject({ fee_cents: 8000, waived_cents: 5000, amount_paid_cents: 0 });

    const zeroed = await priced();
    const adjusted = await owner(zeroed, (q) => q(
      `select * from public.record_adjusted_appointment_settlement(p_studio_id => $1, p_appointment_id => $2, p_method => 'waived', p_amount_cents => 8000,
         p_note => null, p_livemode => false, p_reference_fee_cents => 8000, p_final_fee_cents => 0, p_fee_adjustment_reason => 'Synthetic reason')`,
      [zeroed.studioId, zeroed.appointmentId]));
    expect(adjusted.rows[0].result).toBe("recorded");
    expect((await issue(zeroed, "settlement", adjusted.rows[0].settlement_id)).snapshot).toMatchObject({ fee_cents: 8000, waived_cents: 8000 });

    const paid = await priced();
    expect((await issue(paid, "settlement", await settle(paid, paid.appointmentId, "paid_cash", 8000))).snapshot).toMatchObject({ fee_cents: null });
  });

  it("a superseded payment keeps its issued receipt, unchanged, and reports the adjustment live", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    const issued = await issue(s, "settlement", payment);
    const r = await owner(s, (q) => q(`select * from public.supersede_appointment_settlement($1,$2,'paid_e_transfer',22500,'Synthetic correction',null,false)`,
      [s.studioId, payment]));
    expect(r.rows[0].result).toBe("corrected");
    const after = await issue(s, "settlement", payment);
    expect(after).toMatchObject({ result: "existing", receipt_number: issued.receipt_number, current_state: "superseded" });
    expect(after.snapshot).toEqual(issued.snapshot);
  });

  it("a first issue racing a correction waits for it and never receipts the corrected payment as current", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    let racing: Promise<Row> | null = null;
    let settledEarly = false;
    await owner(s, async (q) => {
      const r = await q(`select * from public.supersede_appointment_settlement($1,$2,'paid_e_transfer',22500,'Synthetic correction',null,false)`,
        [s.studioId, payment]);
      expect(r.rows[0].result).toBe("corrected");
      racing = issue(s, "settlement", payment);
      racing.then(() => { settledEarly = true; }, () => { settledEarly = true; });
      await new Promise((done) => setTimeout(done, 800));
    });
    expect(settledEarly, "issue waits for the uncommitted correction").toBe(false);
    const result = await racing!;
    expect(result.result).toBe("not_eligible");
    expect((await adminQuery(`select count(*)::int n from public.payment_receipts where payment_id = $1`, [payment])).rows[0].n).toBe(0);
  });
});

describe("0501 portal issue: service_role only, and only the payment's own client", () => {
  const portal = (studioId: string, clientId: string, payment: string) =>
    asRole("service_role", (q) => q(`select * from public.issue_client_payment_receipt($1,$2,'settlement',$3)`, [studioId, clientId, payment])).then((r) => r.rows[0]);

  it("issues for the payment's own client, returning the same number the owner sees", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    const mine = await portal(s.studioId, s.clientId, payment);
    expect(mine).toMatchObject({ receipt_number: 1 });
    expect(mine.snapshot.client_id).toBe(s.clientId);
    expect((await issue(s, "settlement", payment)).receipt_number).toBe(1);
  });

  it("refuses another client of the same studio, and the same client id under another studio", async () => {
    const s = await studio();
    const other = await studio();
    const payment = await settle(s, s.appointmentId);
    const [stranger] = (await adminQuery(`insert into public.clients (studio_id, name) values ($1, 'Synthetic other client') returning id`, [s.studioId])).rows;
    expect(await portal(s.studioId, stranger.id, payment)).toMatchObject({ result: "not_eligible", receipt_number: null });
    expect(await portal(other.studioId, s.clientId, payment)).toMatchObject({ result: "not_eligible" });
    expect(await portal(other.studioId, other.clientId, payment)).toMatchObject({ result: "not_eligible" });
    expect((await adminQuery(`select count(*)::int n from public.payment_receipts where payment_id = $1`, [payment])).rows[0].n).toBe(0);
  });

  it("lists only this client's paid and waived payments, never an outstanding balance or another client's", async () => {
    const s = await studio();
    const cash = await settle(s, s.appointmentId);
    const waiver = await settle(s, await extraVisit(s, 7), "waived", 8000);
    await settle(s, await extraVisit(s, 14), "still_owes", 6100);
    const other = await studio();
    await settle(other, other.appointmentId);
    const list = (studioId: string, clientId: string) =>
      asRole("service_role", (q) => q(`select * from public.list_client_payment_receipts($1,$2)`, [studioId, clientId])).then((r) => r.rows);
    const rows = await list(s.studioId, s.clientId);
    expect(rows.map((r) => [r.payment_id, r.method, r.amount_cents])).toEqual([[waiver, "waived", 0], [cash, "paid_cash", 22500]]);
    expect(await list(other.studioId, s.clientId)).toEqual([]);
    const issued = await portal(s.studioId, s.clientId, cash);
    expect(issued.refunds).toEqual([]);
  });

  it("reads a card charge's refunds and open review for its own client only", async () => {
    const s = await studio("succeeded");
    const card = (await adminQuery(`select id from public.payment_charge_attempts where studio_id = $1 and status = 'succeeded'`, [s.studioId])).rows[0].id;
    const refunds = (studioId: string, clientId: string) =>
      asRole("service_role", (q) => q(`select public.client_card_receipt_refunds($1,$2,$3) r`, [studioId, clientId, card])).then((r) => r.rows[0].r);
    expect(await refunds(s.studioId, s.clientId)).toEqual({ refunds: [], under_review: false });
    await adminQuery(
      `insert into public.payment_refunds (studio_id, appointment_id, attempt_id, amount_cents, currency, kind, reason, status, submission_id)
       select studio_id, appointment_id, id, 500, currency, 'payment_reversal', 'Synthetic refund', 'pending_stripe', $2 from public.payment_charge_attempts where id = $1`,
      [card, randomUUID()]);
    const read = await refunds(s.studioId, s.clientId);
    expect(read.refunds).toEqual([expect.objectContaining({ amount_cents: 500, currency: "cad", status: "pending_stripe" })]);
    expect(Object.keys(read.refunds[0]).sort()).toEqual(["amount_cents", "currency", "id", "status"]);
    const other = await studio();
    expect(await refunds(other.studioId, other.clientId)).toBeNull();
    expect(await refunds(s.studioId, other.clientId)).toBeNull();
  });

  it.each(["anon", "authenticated"] as const)("%s cannot call the portal command", async (role) => {
    const s = await studio();
    await expect(asRole(role, (q) => q(`select * from public.issue_client_payment_receipt($1,$2,'settlement',$3)`, [s.studioId, s.clientId, randomUUID()])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q(`select * from public.list_client_payment_receipts($1,$2)`, [s.studioId, s.clientId])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q(`select public.client_card_receipt_refunds($1,$2,$3)`, [s.studioId, s.clientId, randomUUID()])))
      .rejects.toMatchObject({ code: "42501" });
  });
});

describe("0501 legal name: frozen at issue, and never given to service_role", () => {
  const legal = (s: PaymentScenario, given: string) => owner(s, (q) => q(
    `insert into public.client_legal_identities (client_id, studio_id, legal_given_name, legal_middle_name, legal_family_name) values ($1,$2,$3,'  ','Example')
     on conflict (client_id) do update set legal_given_name = excluded.legal_given_name returning client_id`, [s.clientId, s.studioId, given]));

  it("a later edit of the legal name does not change the issued receipt, first opened by the owner or by the client", async () => {
    for (const opener of ["owner", "client"] as const) {
      const s = await studio();
      await legal(s, " Issued  ");
      const payment = await settle(s, s.appointmentId);
      if (opener === "client") {
        const seen = await adminQuery(`select * from public.issue_client_payment_receipt($1,$2,'settlement',$3)`, [s.studioId, s.clientId, payment]);
        expect(seen.rows[0].result).toBe("issued");
        expect(JSON.stringify(seen.rows[0].snapshot)).not.toMatch(/legal_name"|Issued/);
      } else expect((await issue(s, "settlement", payment)).snapshot.client_legal_name).toBe("Issued Example");
      await legal(s, "Edited");
      expect((await issue(s, "settlement", payment)).snapshot.client_legal_name).toBe("Issued Example");
      await expect(adminQuery(`update public.payment_receipts set client_legal_name = 'Edited' where payment_id = $1`, [payment])).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("a client with no legal name keeps none, even after one is recorded", async () => {
    const s = await studio();
    const payment = await settle(s, s.appointmentId);
    expect((await issue(s, "settlement", payment)).snapshot).toHaveProperty("client_legal_name", null);
    await legal(s, "Added");
    expect((await issue(s, "settlement", payment)).snapshot).toHaveProperty("client_legal_name", null);
  });

  it("the owner reads the frozen name; service_role reads the receipt without it", async () => {
    const s = await studio();
    await legal(s, "Issued");
    const payment = await settle(s, s.appointmentId);
    await issue(s, "settlement", payment);
    const column = `select client_legal_name from public.payment_receipts where payment_id = $1`;
    expect((await owner(s, (q) => q(column, [payment]))).rows).toEqual([{ client_legal_name: "Issued Example" }]);
    await expect(asRole("service_role", (q) => q(column, [payment]))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", (q) => q(`select public.payment_receipt_legal_name($1,$2)`, [s.studioId, s.clientId]))).rejects.toMatchObject({ code: "42501" });
    expect((await asRole("service_role", (q) => q(`select receipt_number, snapshot from public.payment_receipts where payment_id = $1`, [payment]))).rows).toHaveLength(1);
  });
});
