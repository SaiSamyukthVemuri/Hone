import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { parkedOrSettled } from "./helpers/waitlist-concurrency";
import { adminQuery, adminTx, asUser, closePool, type UserQuery } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
const created: string[] = [];
async function visit(opts: { completed?: boolean; on?: boolean } = {}): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({
    appointmentStatus: opts.completed === false ? "confirmed" : "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 22500 },
  });
  created.push(s.studioId);
  if (opts.on !== false) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  }
  return s;
}
afterAll(async () => {
  const failures: unknown[] = [];
  try {
    await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created])
      .catch((err) => failures.push(err));
    for (const id of created) await cleanupPaymentScenario(id).catch((err) => failures.push(err));
  } finally {
    await closePool().catch((err) => failures.push(err));
  }
  if (failures.length) throw new AggregateError(failures, "Visit payment fixture cleanup failed");
});
const asOwner = <T,>(s: PaymentScenario, fn: (q: UserQuery) => Promise<T>) => asUser(s.practitionerUserId, fn);
const ensure = (s: PaymentScenario, final: number | null = null, reason: string | null = null) =>
  asOwner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,$3,$4,false)`, [s.studioId, s.appointmentId, final, reason])).then((r) => r.rows[0]);
const payIn = (q: UserQuery, s: PaymentScenario, method: string, cents: number, submission = randomUUID()) =>
  q(`select * from public.record_visit_external_payment($1,$2,$3,$4,$5,null)`, [s.studioId, s.appointmentId, method, cents, submission]).then((r) => r.rows[0]);
const pay = (s: PaymentScenario, method: string, cents: number, submission = randomUUID()) =>
  asOwner(s, (q) => payIn(q, s, method, cents, submission));
const confirm = (s: PaymentScenario, id: string) => asOwner(s, (q) => q(`select * from public.confirm_visit_external_payment($1,$2)`, [s.studioId, id])).then((r) => r.rows[0]);
const voidIt = (s: PaymentScenario, id: string, reason = "synthetic void") =>
  asOwner(s, (q) => q(`select * from public.void_visit_external_payment($1,$2,$3)`, [s.studioId, id, reason])).then((r) => r.rows[0]);
const refund = (s: PaymentScenario, target: { attempt?: string; external?: string }, cents: number, kind = "payment_reversal", submission = randomUUID()) =>
  asOwner(s, (q) =>
    q(`select * from public.request_payment_refund($1,$2,$3,$4,$5,$6,'synthetic refund',$7)`, [s.studioId, s.appointmentId, target.attempt ?? null, target.external ?? null, cents, kind, submission]),
  ).then((r) => r.rows[0]);
const position = (s: PaymentScenario) =>
  asOwner(s, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
let tokenSeq = 0;
const token = () => `${Date.now().toString(36)}${(tokenSeq++).toString(36)}${randomUUID().slice(0, 6)}`;
const card = (s: PaymentScenario, cents: number, status: "ready" | "succeeded" = "succeeded", submission: string | null = null, run: UserQuery = adminQuery) =>
  run(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad',$7,true,'acct_synthetic_live',
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $8,$9,$10,$11
     returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, status,
     status === "succeeded" ? `pi_test_${token()}` : null, status === "succeeded" ? `ch_test_${token()}` : null,
     status === "succeeded" ? new Date().toISOString() : null, submission],
  ).then((r) => r.rows[0].id as string);
const attempts = (s: PaymentScenario) =>
  adminQuery(`select id, amount_cents, status from public.payment_charge_attempts where studio_id=$1 order by created_at`, [s.studioId]).then((r) => r.rows);
const collected = async (s: PaymentScenario) => {
  const p = await position(s);
  return p.confirmed_cents + p.pending_cents + p.card_cents - p.refunded_cents;
};
describe("0394 the rollout key and the bill", () => {
  it("is OFF by default: a studio that is not listed gets split_payments_off and no bill", async () => {
    const s = await visit({ on: false });
    expect((await ensure(s)).result).toBe("split_payments_off");
    expect((await adminQuery(`select 1 from public.visit_bills where studio_id=$1`, [s.studioId])).rowCount).toBe(0);
  });
  it("makes one bill for a completed visit from its quote, idempotently; an unfinished visit gets none", async () => {
    const s = await visit();
    const a = await ensure(s);
    expect(a).toMatchObject({ result: "created", total_cents: 22500, currency: "cad" });
    const b = await ensure(s);
    expect(b).toMatchObject({ result: "exists", bill_id: a.bill_id, total_cents: 22500 });
    expect((await adminQuery(`select 1 from public.visit_bills where studio_id=$1`, [s.studioId])).rowCount).toBe(1);
    const open = await visit({ completed: false });
    expect((await ensure(open)).result).toBe("not_completed");
  });
  it("a changed total needs a reason and keeps the booked fee as evidence", async () => {
    const s = await visit();
    expect((await ensure(s, 20000, null)).result).toBe("invalid_input");
    expect(await ensure(s, 20000, "Loyalty price")).toMatchObject({ result: "created", total_cents: 20000 });
    const row = (await adminQuery(`select reference_fee_cents, fee_adjustment_reason from public.visit_bills where studio_id=$1`, [s.studioId])).rows[0];
    expect(row).toEqual({ reference_fee_cents: 22500, fee_adjustment_reason: "Loyalty price" });
  });
});
describe("0394 splitting one visit: $100 card, $50 cash, $75 transfer", () => {
  it("a double-submitted $50 cash payment is one row and leaves $175 collectable", async () => {
    const s = await visit();
    await ensure(s);
    const sub = randomUUID();
    const first = await pay(s, "paid_cash", 5000, sub);
    const again = await pay(s, "paid_cash", 5000, sub);
    expect(first).toMatchObject({ result: "recorded", state: "confirmed" });
    expect(again).toMatchObject({ result: "already_recorded", payment_id: first.payment_id });
    expect((await adminQuery(`select 1 from public.visit_external_payments where studio_id=$1`, [s.studioId])).rowCount).toBe(1);
    expect((await position(s)).outstanding_cents).toBe(17500);
    expect((await pay(s, "paid_cash", 5000, sub)).result).toBe("already_recorded");
    expect((await pay(s, "paid_cash", 6000, sub)).result).toBe("submission_reused");
  });
  it("[seed 6331] a different cash note cannot reuse the first payment, but another purchase can", async () => {
    const s = await visit();
    await ensure(s);
    const key = randomUUID();
    const cash = (id: string, note: string) => asOwner(s, q => q(
      "select * from public.record_visit_external_payment($1,$2,'paid_cash',5000,$3,$4)",
      [s.studioId, s.appointmentId, id, note],
    )).then(r => r.rows[0]);
    const first = await cash(key, "original");
    expect(first.result).toBe("recorded");
    expect(await cash(key, " original ")).toMatchObject({ result: "already_recorded", payment_id: first.payment_id });
    expect(await cash(key, "changed")).toMatchObject({ result: "submission_reused", payment_id: null });
    expect((await position(s)).outstanding_cents).toBe(17500);
    expect((await cash(randomUUID(), "original")).result).toBe("recorded");
    expect((await position(s)).outstanding_cents).toBe(12500);
  });
  it("the whole split: card $100 + cash $50 + a pending $75 transfer reserves the rest; confirming settles it; $225 collected, never more", async () => {
    const s = await visit();
    await ensure(s);
    await card(s, 10000);
    expect((await pay(s, "paid_cash", 5000)).result).toBe("recorded");
    const t = await pay(s, "paid_e_transfer", 7500);
    expect(t).toMatchObject({ result: "recorded", state: "pending_confirmation" });
    let p = await position(s);
    expect(p).toMatchObject({ total_cents: 22500, confirmed_cents: 5000, pending_cents: 7500, card_cents: 10000, outstanding_cents: 0 });
    expect((await confirm(s, t.payment_id)).result).toBe("confirmed");
    expect((await confirm(s, t.payment_id)).result).toBe("already_confirmed");
    p = await position(s);
    expect(p).toMatchObject({ confirmed_cents: 12500, pending_cents: 0, outstanding_cents: 0 });
    expect(await collected(s)).toBe(22500);
  });
  it("more than the balance is refused (cash and card alike), and nothing is written", async () => {
    const s = await visit();
    await ensure(s);
    await card(s, 10000);
    expect((await pay(s, "paid_cash", 12501)).result).toBe("exceeds_balance");
    await expect(card(s, 12501)).rejects.toMatchObject({ code: "PY002" });
    expect((await attempts(s)).length).toBe(1);
    expect(await collected(s)).toBe(10000);
  });
});
async function backend(q: UserQuery): Promise<number> {
  await q("set local statement_timeout = '6s'");
  return (await q("select pg_backend_pid() as pid")).rows[0].pid;
}

async function compete<T>(
  hold: (q: UserQuery) => Promise<unknown>,
  start: (identify: (q: UserQuery) => Promise<void>) => Promise<T>,
  beforeCommit?: (q: UserQuery) => Promise<unknown>,
): Promise<T> {
  const started = Promise.withResolvers<number>();
  const inflight: Promise<T>[] = [];
  try {
    const { pending } = await adminTx(async (q) => {
      const holder = await backend(q);
      await hold(q);
      const pending = start(async (waiter) => { started.resolve(await backend(waiter)); });
      inflight.push(pending);
      void pending.then(
        () => started.reject(new Error("Contender completed before identifying its connection")),
        (cause) => started.reject(new Error("Contender failed before identifying its connection", { cause })),
      );
      const waiter = await started.promise;
      expect(waiter).not.toBe(holder);
      expect(await parkedOrSettled(waiter, pending, 4_000)).toBe("parked");
      const blockers = await adminQuery("select pg_blocking_pids($1) as ids", [waiter]);
      expect(blockers.rows).toEqual([{ ids: [holder] }]);
      await beforeCommit?.(q);
      return { pending };
    });
    return await pending;
  } finally {
    await Promise.allSettled(inflight);
  }
}

describe("0394 a pending transfer RESERVES its amount (both click orders and a real race)", () => {
  async function reserved() {
    const s = await visit();
    await ensure(s);
    await card(s, 10000);
    await pay(s, "paid_cash", 5000);
    const t = await pay(s, "paid_e_transfer", 7500);
    return { s, transferId: t.payment_id as string };
  }
  it("(a) the card is clicked first, then the transfer is confirmed: the card is refused with the reserved message, $225 ends collected", async () => {
    const { s, transferId } = await reserved();
    const before = (await attempts(s)).length;
    await expect(card(s, 7500, "ready")).rejects.toMatchObject({ code: "PY001", message: expect.stringContaining("This amount is reserved for a pending transfer") });
    expect((await confirm(s, transferId)).result).toBe("confirmed");
    expect((await attempts(s)).length).toBe(before);
    expect(await collected(s)).toBe(22500);
  });
  it("(b) the transfer is confirmed first, then the card is clicked: refused (nothing left to collect), $225 ends collected", async () => {
    const { s, transferId } = await reserved();
    await confirm(s, transferId);
    await expect(card(s, 7500, "ready")).rejects.toMatchObject({ code: "PY002" });
    expect(await collected(s)).toBe(22500);
    expect((await attempts(s)).length).toBe(1);
  });
  it("truly concurrent: confirm and card at the same instant, many times: the card never gets in and the bill never passes $225", async () => {
    for (let i = 0; i < 4; i += 1) {
      const { s, transferId } = await reserved();
      const [c, k] = await Promise.allSettled([confirm(s, transferId), card(s, 7500, "ready")]);
      expect(c.status).toBe("fulfilled");
      expect(k.status).toBe("rejected");
      expect(["PY001", "PY002"]).toContain((k as PromiseRejectedResult).reason.code);
      expect(await collected(s)).toBe(22500);
      expect((await attempts(s)).length).toBe(1);
    }
  });
  it("a card and a transfer for the last $75 at the same moment, many times: exactly one holds it and the bill never passes $225", async () => {
    for (let i = 0; i < 4; i += 1) {
      const s = await visit();
      await ensure(s);
      await card(s, 15000);
      const [t, k] = await Promise.allSettled([pay(s, "paid_e_transfer", 7500), card(s, 7500, "ready")]);
      const transfer = t.status === "fulfilled" ? t.value.result : String(t.reason);
      const cardAnswer = k.status === "fulfilled" ? "made" : k.reason.code;
      expect(["recorded + PY001", "exceeds_balance + made"]).toContain(`${transfer} + ${cardAnswer}`);
      expect(await collected(s)).toBe(22500);
    }
  });
  it("card first, overlap FORCED: a transfer sent while the card is still being written waits for it, then is refused and records nothing", async () => {
    const s = await visit();
    await ensure(s);
    await card(s, 15000);
    const transfer = await compete(
      (q) => card(s, 7500, "ready", null, q),
      (identify) => asOwner(s, async (q) => {
        await identify(q);
        return payIn(q, s, "paid_e_transfer", 7500);
      }),
    );
    expect(transfer.result).toBe("exceeds_balance");
    expect((await adminQuery(`select 1 from public.visit_external_payments where studio_id=$1`, [s.studioId])).rowCount).toBe(0);
    expect((await attempts(s)).map((a) => [a.amount_cents, a.status])).toEqual([[15000, "succeeded"], [7500, "ready"]]);
    expect(await collected(s)).toBe(22500);
  });
  it("two cards racing for the last $75 of a visit: exactly one is made", async () => {
    const s = await visit();
    await ensure(s);
    await card(s, 15000);
    const results = await Promise.allSettled([card(s, 7500, "ready"), card(s, 7500, "ready"), card(s, 7500, "ready")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await collected(s)).toBe(22500);
  });
  it("overlap is FORCED, not hoped for: while another transaction holds the visit's lock, a card waits behind it, then is refused", async () => {
    const { s, transferId } = await reserved();
    const result = await compete(
      (q) => q("select pg_advisory_xact_lock(public.appointment_settlement_lock_key($1))", [s.appointmentId]),
      (identify) => adminTx(async (q) => {
        await identify(q);
        return card(s, 7500, "ready", null, q);
      }).then(() => "made", (e) => e.code as string),
      (q) => q("update public.visit_external_payments set state = 'confirmed', confirmed_by_practitioner_id = recorded_by_practitioner_id where id = $1", [transferId]),
    );
    expect(result).toBe("PY002");
    expect(await collected(s)).toBe(22500);
    expect((await attempts(s)).length).toBe(1);
  });
  it("a void releases the $75: one $75 card then succeeds, exactly once", async () => {
    const { s, transferId } = await reserved();
    expect((await voidIt(s, transferId)).result).toBe("voided");
    expect((await voidIt(s, transferId)).result).toBe("already_voided");
    expect((await confirm(s, transferId)).result).toBe("voided");
    expect((await position(s)).outstanding_cents).toBe(7500);
    await card(s, 7500, "ready");
    await expect(card(s, 7500, "ready")).rejects.toMatchObject({ code: "PY002" });
    expect(await collected(s)).toBe(22500);
  });
  it("a confirmed payment is final: it cannot be voided (money returned later is a refund)", async () => {
    const { s, transferId } = await reserved();
    await confirm(s, transferId);
    expect((await voidIt(s, transferId)).result).toBe("confirmed_is_final");
  });
  it("a cash payment that would take reserved money is refused with the reserved reason", async () => {
    const { s } = await reserved();
    expect((await pay(s, "paid_cash", 7500)).result).toBe("reserved_for_pending_transfer");
    expect((await pay(s, "paid_cash", 1)).result).toBe("reserved_for_pending_transfer");
    expect((await pay(s, "paid_cash", 7501)).result).toBe("exceeds_balance");
  });
});
describe("0394 refunds against a selected payment", () => {
  it("an external refund is recorded at once; a payment_reversal does NOT reopen a balance (Sam, 27 Nov 2026); the cap is per payment", async () => {
    const s = await visit();
    await ensure(s);
    const cash = (await pay(s, "paid_cash", 10000)).payment_id as string;
    const r = await refund(s, { external: cash }, 4000);
    expect(r).toMatchObject({ result: "requested", status: "succeeded" });
    expect((await position(s)).outstanding_cents).toBe(22500 - 10000);
    expect((await position(s)).refunded_cents).toBe(4000);
    expect((await refund(s, { external: cash }, 6001)).result).toBe("exceeds_refundable");
    expect((await refund(s, { external: cash }, 6000)).result).toBe("requested");
    expect((await refund(s, { external: cash }, 1)).result).toBe("exceeds_refundable");
  });
  it("$225 fully paid, then a $40 reversal: nothing is outstanding and a $40 charge is refused as exceeds_balance", async () => {
    const s = await visit();
    await ensure(s);
    await card(s, 10000);
    await pay(s, "paid_cash", 5000);
    const transfer = (await pay(s, "paid_e_transfer", 7500)).payment_id as string;
    await confirm(s, transfer);
    expect((await position(s)).outstanding_cents).toBe(0);
    const cash = (await adminQuery(`select id from public.visit_external_payments where studio_id=$1 and method='paid_cash'`, [s.studioId])).rows[0].id as string;
    expect((await refund(s, { external: cash }, 4000)).result).toBe("requested");
    const p = await position(s);
    expect([p.outstanding_cents, p.refunded_cents]).toEqual([0, 4000]);
    expect((await pay(s, "paid_cash", 4000)).result).toBe("exceeds_balance");
    await expect(card(s, 4000, "ready")).rejects.toMatchObject({ code: "PY002" });
  });
  it("$225 bill with $185 received: $40 is outstanding and a $40 charge is accepted", async () => {
    const s = await visit();
    await ensure(s);
    await card(s, 10000);
    await pay(s, "paid_cash", 5000);
    await confirm(s, (await pay(s, "paid_e_transfer", 3500)).payment_id as string);
    expect((await position(s)).outstanding_cents).toBe(4000);
    expect((await pay(s, "paid_cash", 4000)).result).toBe("recorded");
    expect((await position(s)).outstanding_cents).toBe(0);
  });
  it("an unpaid bill with a reversal: outstanding is unchanged by the reversal", async () => {
    const s = await visit();
    await ensure(s);
    const cash = (await pay(s, "paid_cash", 18500)).payment_id as string;
    expect((await position(s)).outstanding_cents).toBe(4000);
    expect((await refund(s, { external: cash }, 2000)).result).toBe("requested");
    const p = await position(s);
    expect([p.outstanding_cents, p.refunded_cents]).toEqual([4000, 2000]);
  });
  it("a $40 price reduction on a fully paid visit: the bill drops to $185 and outstanding follows today's rule (still 0)", async () => {
    const s = await visit();
    await ensure(s);
    const cash = (await pay(s, "paid_cash", 22500)).payment_id as string;
    expect((await refund(s, { external: cash }, 4000, "price_reduction")).result).toBe("requested");
    const p = await position(s);
    expect([p.total_cents, p.outstanding_cents, p.refunded_cents]).toEqual([18500, 0, 4000]);
  });
  it("a price_reduction lowers the bill by the amount and leaves the balance unchanged; the old bill is kept, superseded", async () => {
    const s = await visit();
    await ensure(s);
    const cash = (await pay(s, "paid_cash", 10000)).payment_id as string;
    const before = await position(s);
    const r = await refund(s, { external: cash }, 3000, "price_reduction");
    expect(r.result).toBe("requested");
    const after = await position(s);
    expect(after.total_cents).toBe(19500);
    expect(after.outstanding_cents).toBe(before.outstanding_cents);
    const bills = (await adminQuery(`select total_cents, superseded_at is not null as old from public.visit_bills where studio_id=$1 order by created_at`, [s.studioId])).rows;
    expect(bills).toEqual([{ total_cents: 22500, old: true }, { total_cents: 19500, old: false }]);
  });
  it.each([
    [6332, "price_reduction", "synthetic refund"],
    [6333, "payment_reversal", "different reason"],
  ] as const)("[seed %i] a changed refund cannot claim an earlier receipt", async (_, kind, reason) => {
    const s = await visit();
    await ensure(s);
    const cash = (await pay(s, "paid_cash", 10000)).payment_id;
    const key = randomUUID();
    const original = await refund(s, { external: cash }, 2500, "payment_reversal", key);
    expect(original.result).toBe("requested");
    const before = await position(s);
    const changed = await asOwner(s, q => q(
      "select * from public.request_payment_refund($1,$2,null,$3,2500,$4,$5,$6)",
      [s.studioId, s.appointmentId, cash, kind, reason, key],
    ));
    expect(changed.rows).toEqual([{ result: "submission_reused", refund_id: null, status: null, bill_id: null }]);
    expect(await position(s)).toEqual(before);
    expect((await adminQuery("select id, kind, reason from public.payment_refunds where studio_id=$1", [s.studioId])).rows)
      .toEqual([{ id: original.refund_id, kind: "payment_reversal", reason: "synthetic refund" }]);
  });
  it("a retried refund submission returns the first refund and changes nothing", async () => {
    const s = await visit();
    await ensure(s);
    const cash = (await pay(s, "paid_cash", 10000)).payment_id as string;
    const sub = randomUUID();
    const a = await refund(s, { external: cash }, 2500, "payment_reversal", sub);
    const b = await refund(s, { external: cash }, 2500, "payment_reversal", sub);
    expect(b).toMatchObject({ result: "already_requested", refund_id: a.refund_id });
    expect((await refund(s, { external: cash }, 2600, "payment_reversal", sub)).result).toBe("submission_reused");
    expect((await adminQuery(`select 1 from public.payment_refunds where studio_id=$1 and not legacy`, [s.studioId])).rowCount).toBe(1);
  });
  it("a card refund is pending, settled once by Stripe's outcome (replays change nothing); $40 of $100 leaves $60 refundable", async () => {
    const s = await visit();
    await ensure(s);
    const a = await card(s, 10000);
    const r = await refund(s, { attempt: a }, 4000);
    expect(r).toMatchObject({ result: "requested", status: "pending_stripe" });
    const fin = (outcome: string, extra: Partial<{ id: string; fee: number | null }> = {}) =>
      adminQuery(`select * from public.finish_payment_refund($1,$2,$3,'succeeded',null,null,$4)`, [r.refund_id, outcome, extra.id ?? `re_test_${token()}`, extra.fee ?? null]).then((x) => x.rows[0]);
    const done = await fin("succeeded", { id: `re_${token()}`, fee: 20 });
    expect(done.result).toBe("succeeded");
    expect((await fin("succeeded")).result).toBe("already_settled");
    expect((await adminQuery(`select status, platform_fee_returned_cents from public.payment_refunds where id=$1`, [r.refund_id])).rows[0]).toEqual({ status: "succeeded", platform_fee_returned_cents: 20 });
    expect(await adminQuery(`select public.payment_refundable_cents($1, null) as n`, [a]).then((x) => x.rows[0].n)).toBe(6000);
    expect((await refund(s, { attempt: a }, 6001)).result).toBe("exceeds_refundable");
  });
  it("a failed card refund consumes nothing and is retried as a NEW row; a failed price reduction gives the price back", async () => {
    const s = await visit();
    await ensure(s);
    const a = await card(s, 10000);
    const r = await refund(s, { attempt: a }, 4000, "price_reduction");
    expect((await position(s)).total_cents).toBe(18500);
    const failed = await adminQuery(`select * from public.finish_payment_refund($1,'failed',null,'failed','card_declined','Declined',null)`, [r.refund_id]).then((x) => x.rows[0]);
    expect(failed.result).toBe("failed");
    expect((await position(s)).total_cents).toBe(22500);
    expect(await adminQuery(`select public.payment_refundable_cents($1, null) as n`, [a]).then((x) => x.rows[0].n)).toBe(10000);
    expect((await refund(s, { attempt: a }, 4000)).result).toBe("requested");
  });
  it("the payment must be settled: a ready (unpaid) card attempt cannot be refunded", async () => {
    const s = await visit();
    await ensure(s);
    const a = await card(s, 5000, "ready");
    expect((await refund(s, { attempt: a }, 1000)).result).toBe("payment_not_refundable");
  });
});
describe("0394 who can run what", () => {
  it("anon and public run nothing; authenticated cannot run the Stripe outcome; service_role cannot run the staff commands", async () => {
    const r = await adminQuery(`
      select f,
             has_function_privilege('anon', f, 'execute') as anon,
             has_function_privilege('authenticated', f, 'execute') as auth,
             has_function_privilege('service_role', f, 'execute') as svc
        from unnest(array[
          'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)',
          'public.record_visit_external_payment(uuid,uuid,text,integer,uuid,text)',
          'public.confirm_visit_external_payment(uuid,uuid)',
          'public.void_visit_external_payment(uuid,uuid,text)',
          'public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid)',
          'public.get_visit_payment_position(uuid,uuid)',
          'public.finish_payment_refund(uuid,text,text,text,text,text,integer)',
          'public.visit_payment_position(uuid,uuid)',
          'public.visit_payment_refusal(uuid,uuid,integer,boolean)',
          'public.visit_bill_supersede(uuid,uuid,integer,text,uuid)',
          'public.payment_charge_attempts_visit_bill_guard()']) f`);
    for (const row of r.rows) expect(row.anon, row.f).toBe(false);
    const by = Object.fromEntries(r.rows.map((x) => [x.f.split("(")[0].replace("public.", ""), x]));
    for (const staff of ["ensure_visit_bill", "record_visit_external_payment", "confirm_visit_external_payment", "void_visit_external_payment", "request_payment_refund", "get_visit_payment_position"]) {
      expect(by[staff].auth, staff).toBe(true);
      expect(by[staff].svc, staff).toBe(false);
    }
    expect(by.finish_payment_refund).toMatchObject({ auth: false, svc: true });
    for (const internal of ["visit_payment_position", "visit_payment_refusal", "visit_bill_supersede", "payment_charge_attempts_visit_bill_guard"]) {
      expect(by[internal], internal).toMatchObject({ anon: false, auth: false, svc: false });
    }
  });
  it("a member of ANOTHER studio is refused every staff command and reads no position", async () => {
    const mine = await visit();
    const other = await visit();
    await ensure(mine);
    await expect(
      asUser(other.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [mine.studioId, mine.appointmentId])),
    ).rejects.toBeTruthy();
    const read = await asUser(other.practitionerUserId, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [mine.studioId, mine.appointmentId]));
    expect(read.rows).toEqual([]);
  });
});
describe("0394 a visit without a bill behaves exactly as before", () => {
  it("the one-active-card-attempt-per-session rule still holds, and no bill is stamped", async () => {
    const s = await visit();
    const a = await card(s, 22500, "ready");
    expect((await adminQuery(`select visit_bill_id from public.payment_charge_attempts where id=$1`, [a])).rows[0].visit_bill_id).toBeNull();
    await expect(card(s, 22500, "ready")).rejects.toMatchObject({ code: "23505" });
  });
  it("a repeated prepare with the same submission id returns the first attempt (unique per studio)", async () => {
    const s = await visit();
    const sub = randomUUID();
    await card(s, 5000, "ready", sub);
    await expect(card(s, 5000, "ready", sub)).rejects.toMatchObject({ code: "23505" });
  });
  it("ensure_visit_bill refuses a visit that already has a card payment", async () => {
    const s = await visit();
    await card(s, 22500, "succeeded");
    expect((await ensure(s)).result).toBe("card_payment_exists");
    expect((await adminQuery(`select 1 from public.visit_bills where studio_id=$1`, [s.studioId])).rowCount).toBe(0);
  });
  it("ensure_visit_bill refuses a visit that already has a settlement (paid another way), and writes no bill", async () => {
    const s = await visit();
    const rec = await asOwner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,'paid_cash',22500,null,false)`, [s.studioId, s.appointmentId]));
    expect(rec.rows[0].result).toBe("recorded");
    expect((await ensure(s)).result).toBe("already_settled");
    expect((await adminQuery(`select 1 from public.visit_bills where studio_id=$1`, [s.studioId])).rowCount).toBe(0);
  });
});
describe("HON-206 slice 2: a new card charge after a verified full refund, on the existing bill commands", () => {
  const refundInFull = (id: string, cents?: number) =>
    adminQuery(
      `update public.payment_charge_attempts set refund_status='succeeded', refund_amount_cents=coalesce($2, amount_cents), refunded_at=now(),
         stripe_refund_id=$3, stripe_refund_status='succeeded', stripe_charge_refund_event_id=$4, stripe_charge_refund_event_created=extract(epoch from now())::bigint
       where id=$1`,
      [id, cents ?? null, `re_test_${token()}`, `evt_test_${token()}`],
    );
  const rowOf = (id: string) => adminQuery(`select to_jsonb(a) as r from public.payment_charge_attempts a where id=$1`, [id]).then((r) => r.rows[0].r);

  it("bills the corrected fee and takes a NEW attempt on the same session; the refunded charge row is untouched", async () => {
    const s = await visit();
    const first = await card(s, 22500, "succeeded");
    await refundInFull(first);
    const before = await rowOf(first);
    const bill = await ensure(s, 6000, "session ran short");
    expect(bill).toMatchObject({ result: "created", total_cents: 6000 });
    const again = await card(s, 6000, "ready");
    expect(again).not.toBe(first);
    const stamped = await adminQuery(`select visit_bill_id, session_id from public.payment_charge_attempts where id=$1`, [again]);
    expect(stamped.rows[0]).toEqual({ visit_bill_id: bill.bill_id, session_id: s.sessionId });
    expect(await rowOf(first)).toEqual(before);
    await expect(card(s, 100, "ready")).rejects.toMatchObject({ code: "PY002" });
  });
  it("refuses a bill while the earlier charge is only partly refunded", async () => {
    const s = await visit();
    await refundInFull(await card(s, 22500, "succeeded"), 3000);
    expect((await ensure(s, 6000, "session ran short")).result).toBe("card_payment_exists");
  });
  it("refuses a bill while the earlier refund is still pending at Stripe", async () => {
    const s = await visit();
    const first = await card(s, 22500, "succeeded");
    await adminQuery(`update public.payment_charge_attempts set refund_status='pending_stripe', refund_amount_cents=amount_cents where id=$1`, [first]);
    expect((await ensure(s, 6000, "session ran short")).result).toBe("card_payment_exists");
  });
  it("refuses a bill while a charge is in flight at Stripe or a prepared row carries a PaymentIntent (#2124)", async () => {
    const inFlight = await visit();
    const a = await card(inFlight, 22500, "ready");
    await adminQuery(`update public.payment_charge_attempts set status='pending_stripe', stripe_payment_intent_id=$2 where id=$1`, [a, `pi_test_${token()}`]);
    expect((await ensure(inFlight, 6000, "session ran short")).result).toBe("card_payment_exists");
    const sent = await visit();
    const b = await card(sent, 22500, "ready");
    await adminQuery(`update public.payment_charge_attempts set stripe_payment_intent_id=$2 where id=$1`, [b, `pi_test_${token()}`]);
    expect((await ensure(sent, 6000, "session ran short")).result).toBe("card_payment_exists");
  });
  it("refuses a bill once an outcome was recorded after the refund (still owes)", async () => {
    const s = await visit();
    await refundInFull(await card(s, 22500, "succeeded"));
    const rec = await asOwner(s, (q) => q(`select * from public.record_appointment_settlement($1,$2,'still_owes',6000,null,false)`, [s.studioId, s.appointmentId]));
    expect(rec.rows[0].result).toBe("recorded");
    expect((await ensure(s, 6000, "session ran short")).result).toBe("already_settled");
  });
  it("with split payments off for the studio, a fully refunded visit gets no bill", async () => {
    const s = await visit({ on: false });
    await refundInFull(await card(s, 22500, "succeeded"));
    expect((await ensure(s, 6000, "session ran short")).result).toBe("split_payments_off");
  });
});
