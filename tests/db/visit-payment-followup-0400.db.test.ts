import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool, seedHistoricalAppointmentAudit } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0400 (follow-up to 0393/0394): two Codex P2 findings on #1827. Synthetic values only.
//   1. flag_payment_refund_review ordered by (event time, status rank): a tied PENDING event never regresses a settled review.
//   1b. (Codex P2, 0394:681) a failed or canceled event with NO review yet is remembered as a closed row, so an OLDER pending event cannot open an unacknowledgeable review.
//   2. appointment_has_blocking_dependents counts split-payment money, so outcome repair cannot revert a paid split visit.
// Every case names the failure it closes. The FIRST describe fails on a database without 0400 (that is the fail-first proof).

type Row = Record<string, unknown>;
const created: string[] = [];
let seq = 0;
const tok = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().replace(/-/g, "").slice(0, 8)}`;
const REASON = "Marked complete by mistake, client rebooked";

async function visit(opts: { withSession?: boolean } = {}): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: opts.withSession ?? true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 22500 },
  });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  return s;
}
afterAll(async () => {
  for (const id of created) {
    await adminQuery(`alter table public.payment_refund_reviews disable trigger payment_refund_reviews_guard_trg`).catch(() => undefined);
    await adminQuery(`delete from public.payment_refund_reviews where studio_id = $1`, [id]).catch(() => undefined);
    await adminQuery(`alter table public.payment_refund_reviews enable trigger payment_refund_reviews_guard_trg`).catch(() => undefined);
    await cleanupPaymentScenario(id).catch(() => undefined);
  }
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

const owner = <T,>(s: PaymentScenario, fn: (q: (t: string, p?: unknown[]) => Promise<{ rows: any[] }>) => Promise<T>) => asUser(s.practitionerUserId, fn);
const ensure = (s: PaymentScenario) => owner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
const cash = (s: PaymentScenario, cents: number) =>
  owner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,'paid_cash',$3,$4,null)`, [s.studioId, s.appointmentId, cents, randomUUID()])).then((r) => r.rows[0]);
const transfer = (s: PaymentScenario, cents: number) =>
  owner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,'paid_e_transfer',$3,$4,null)`, [s.studioId, s.appointmentId, cents, randomUUID()])).then((r) => r.rows[0]);
const cardRow = (s: PaymentScenario, cents: number) =>
  adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad','succeeded',false,
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $7,$8,now(),$9 returning id`,
    [s.studioId, s.clientId, s.sessionId ?? null, s.appointmentId, s.practitionerId, cents, `pi_test_${tok()}`, `ch_test_${tok()}`, randomUUID()],
  ).then((r) => r.rows[0].id as string);
const blocking = async (s: PaymentScenario) =>
  (await adminQuery(`select public.appointment_has_blocking_dependents($1,$2) b`, [s.appointmentId, s.studioId])).rows[0].b as string | null;
const status = async (s: PaymentScenario) => (await adminQuery(`select status from public.appointments where id=$1`, [s.appointmentId])).rows[0].status as string;
const auditCount = async (s: PaymentScenario) => Number((await adminQuery(`select count(*)::int n from public.appointment_audit where appointment_id=$1`, [s.appointmentId])).rows[0].n);
const revert = async (s: PaymentScenario) =>
  (await adminQuery(`select public.revert_appointment_outcome($1,$2,$3,'completed',$4) code`, [s.appointmentId, s.studioId, s.practitionerUserId, REASON])).rows[0].code as string;
/** A repairable, UNCHARTED completed visit: the 72-hour baseline exists and no session hangs off it. */
async function repairable(withSession = false): Promise<PaymentScenario> {
  const s = await visit({ withSession });
  await seedHistoricalAppointmentAudit({ appointmentId: s.appointmentId, actorType: "practitioner", actorId: s.practitionerId, action: "marked_complete", createdAtSql: "now() - interval '1 hour'" });
  return s;
}

const flag = async (attempt: string, refund: string, st: string, event: string, at: number, cents = 3000) =>
  (await adminQuery(`select * from public.flag_payment_refund_review($1,$2,$3,$4,'cad',$5,$6,'partial_dashboard_refund',null)`, [attempt, refund, st, cents, event, at])).rows[0] as { result: string; review_id: string | null };
const review = async (attempt: string) => (await adminQuery(`select * from public.payment_refund_reviews where attempt_id=$1 order by opened_at`, [attempt])).rows as Row[];
const resolveReview = (s: PaymentScenario, id: string) => owner(s, (q) => q(`select * from public.resolve_payment_refund_review($1)`, [id])).then((r) => r.rows[0]?.result as string);
async function billedCard(cents = 10000) {
  const s = await visit();
  await ensure(s);
  return { s, a: await cardRow(s, cents) };
}
const T = 1700000000;

describe("1. a tied event never regresses a settled refund review (0394 used >=)", () => {
  it("succeeded then a PENDING event with the SAME created time: the review stays succeeded and the owner can acknowledge it", async () => {
    const { s, a } = await billedCard();
    const id = `re_${tok()}`;
    expect((await flag(a, id, "succeeded", `evt_${tok()}`, T)).result).toBe("flagged");
    const tied = await flag(a, id, "pending", `evt_${tok()}`, T);
    expect(tied.result).toBe("already_flagged");
    expect((await review(a))[0].stripe_refund_status).toBe("succeeded");
    expect(await resolveReview(s, (await review(a))[0].id as string)).toBe("resolved");
  });

  it("the same with requires_action as the tied event", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await flag(a, id, "succeeded", `evt_${tok()}`, T);
    await flag(a, id, "requires_action", `evt_${tok()}`, T);
    expect((await review(a))[0].stripe_refund_status).toBe("succeeded");
  });

  it("a tied FAILED or CANCELED event does not close a settled (succeeded) review either: the refund really happened", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await flag(a, id, "succeeded", `evt_${tok()}`, T);
    expect((await flag(a, id, "failed", `evt_${tok()}`, T)).result).toBe("already_flagged");
    expect((await flag(a, id, "canceled", `evt_${tok()}`, T)).result).toBe("already_flagged");
    const r = (await review(a))[0];
    expect(r.stripe_refund_status).toBe("succeeded");
    expect(r.resolved_at).toBeNull();
  });

  it("a settled status is never replaced by an unsettled one even when the unsettled event is LATER", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await flag(a, id, "succeeded", `evt_${tok()}`, T);
    await flag(a, id, "pending", `evt_${tok()}`, T + 50);
    expect((await review(a))[0].stripe_refund_status).toBe("succeeded");
  });
});

describe("1. what must not change in flag_payment_refund_review", () => {
  it("pending then succeeded at the SAME time: the higher rank wins (pending -> requires_action -> succeeded)", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await flag(a, id, "pending", `evt_${tok()}`, T);
    await flag(a, id, "requires_action", `evt_${tok()}`, T);
    expect((await review(a))[0].stripe_refund_status).toBe("requires_action");
    await flag(a, id, "succeeded", `evt_${tok()}`, T);
    expect((await review(a))[0].stripe_refund_status).toBe("succeeded");
  });

  it("a strictly later event still wins; a strictly older one never does (the 0394 behaviour)", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await flag(a, id, "pending", `evt_${tok()}`, T);
    await flag(a, id, "succeeded", `evt_${tok()}`, T + 10);
    expect((await review(a))[0].stripe_refund_status).toBe("succeeded");
    await flag(a, id, "pending", `evt_${tok()}`, T - 10);
    expect((await review(a))[0].stripe_refund_status).toBe("succeeded");
  });

  it("a later failed or canceled event on an UNSETTLED review still auto-closes it and frees the capacity", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await flag(a, id, "pending", `evt_${tok()}`, T);
    expect((await flag(a, id, "failed", `evt_${tok()}`, T + 1)).result).toBe("auto_closed");
    expect((await review(a))[0]).toMatchObject({ closed_code: "auto_failed" });
    const id2 = `re_${tok()}`;
    await flag(a, id2, "pending", `evt_${tok()}`, T);
    expect((await flag(a, id2, "canceled", `evt_${tok()}`, T)).result).toBe("auto_closed"); // tied but a higher rank than pending
    expect((await review(a)).map((r) => r.closed_code).sort()).toEqual(["auto_canceled", "auto_failed"]);
  });

  it("two DIFFERENT settled statuses at one instant keep the first and leave the review open for support", async () => {
    const { a } = await billedCard();
    const id2 = `re_${tok()}`;
    await flag(a, id2, "succeeded", `evt_${tok()}`, T);
    expect((await flag(a, id2, "canceled", `evt_${tok()}`, T)).result).toBe("already_flagged");
    expect((await review(a)).filter((r) => r.stripe_refund_id === id2)[0]).toMatchObject({ stripe_refund_status: "succeeded", resolved_at: null });
  });

  it("the function's EXECUTE posture is unchanged: service_role only", async () => {
    const f = "public.flag_payment_refund_review(uuid,text,text,integer,text,text,bigint,text,text)";
    const r = await adminQuery(
      `select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s, has_function_privilege('public',$1,'execute') p`,
      [f],
    );
    expect(r.rows[0]).toEqual({ a: false, u: false, s: true, p: false });
  });
});

describe("1b. terminal refund evidence is kept even when no review exists yet (Codex P2 on 0394)", () => {
  const alerts = async (refund: string) => Number((await adminQuery(`select count(*)::int n from public.ops_alerts where safe_details->>'stripe_refund_id' = $1`, [refund])).rows[0].n);
  it.each([["failed", "auto_failed"], ["canceled", "auto_canceled"]])("%s first (newer), then the OLDER pending event: no open review, no alert, the owner has nothing to acknowledge", async (st, closed) => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    expect((await flag(a, id, st, `evt_${tok()}`, T + 20)).result).toBe("ignored");
    const rows = (await review(a)).filter((r) => r.stripe_refund_id === id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stripe_refund_status: st, closed_code: closed });
    expect(rows[0].resolved_at).not.toBeNull();
    const late = await flag(a, id, "pending", `evt_${tok()}`, T + 5);
    expect(late.result).toBe("already_flagged");
    expect((await review(a)).filter((r) => r.stripe_refund_id === id && r.resolved_at === null)).toHaveLength(0);
    expect(await alerts(id)).toBe(0);
  });
  it("an older pending event with the terminal at the SAME second is also refused (tie)", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await flag(a, id, "failed", `evt_${tok()}`, T);
    expect((await flag(a, id, "pending", `evt_${tok()}`, T)).result).toBe("already_flagged");
    expect((await review(a)).filter((r) => r.stripe_refund_id === id && r.resolved_at === null)).toHaveLength(0);
  });
  it("a payment already fully refunded: a failed event returns ignored and stores NOTHING for that refund", async () => {
    const { a } = await billedCard();
    // The setup must succeed (no swallowed error): the attempt carries a full dashboard refund, as the 0394 review tests build it.
    await adminQuery(
      `update public.payment_charge_attempts set refund_status='succeeded', refund_amount_cents=amount_cents, stripe_refund_id=$2, stripe_refund_status='succeeded', stripe_refund_event_id=$3,
         stripe_refund_event_created=extract(epoch from now())::bigint where id=$1`,
      [a, `re_${tok()}`, `evt_${tok()}`],
    );
    const id = `re_${tok()}`;
    expect((await flag(a, id, "failed", `evt_${tok()}`, T)).result).toBe("ignored");
    expect((await review(a)).filter((x) => x.stripe_refund_id === id)).toHaveLength(0);
  });
  it("a refund the payment already records as its own (the attempt's stripe_refund_id): a failed event returns ignored and stores NOTHING", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    await adminQuery(`update public.payment_charge_attempts set stripe_refund_id=$2 where id=$1`, [a, id]);
    expect((await flag(a, id, "failed", `evt_${tok()}`, T)).result).toBe("ignored");
    expect((await review(a)).filter((x) => x.stripe_refund_id === id)).toHaveLength(0);
  });
  it("a pending event FIRST still opens the review exactly as before, and a later failed one auto-closes it", async () => {
    const { a } = await billedCard();
    const id = `re_${tok()}`;
    expect((await flag(a, id, "pending", `evt_${tok()}`, T)).result).toBe("flagged");
    expect((await flag(a, id, "failed", `evt_${tok()}`, T + 9)).result).toBe("auto_closed");
  });
});

describe("2. outcome repair cannot revert a visit carrying split-payment money (the helper counted none of it)", () => {
  it("cash on an uncharted visit: blocked_payment_state, and the refusal is a total no-op (status, audit rows)", async () => {
    const s = await repairable();
    expect((await ensure(s)).result).toBe("created");
    expect((await cash(s, 5000)).result).toBe("recorded");
    expect(await blocking(s)).toBe("payment_state");
    const audit = await auditCount(s);
    expect(await revert(s)).toBe("blocked_payment_state");
    expect(await status(s)).toBe("completed");
    expect(await auditCount(s)).toBe(audit);
  });

  it("a PENDING transfer (it reserves money) blocks too", async () => {
    const s = await repairable();
    await ensure(s);
    await transfer(s, 4000);
    expect(await blocking(s)).toBe("payment_state");
    expect(await revert(s)).toBe("blocked_payment_state");
  });

  it("CARD-ONLY split pin: a succeeded card payment on a billed visit, no cash or transfer at all, blocks (the chart was deleted, so linked_session no longer does)", async () => {
    const s = await repairable(true);
    await ensure(s);
    const a = await cardRow(s, 22500);
    const bound = await adminQuery(`select visit_bill_id from public.payment_charge_attempts where id=$1`, [a]);
    expect(bound.rows[0].visit_bill_id, "the guard stamped the bill on the card attempt").not.toBeNull();
    expect((await adminQuery(`select count(*)::int n from public.visit_external_payments where appointment_id=$1`, [s.appointmentId])).rows[0].n).toBe(0);
    expect(await blocking(s), "with the chart linked, the older class reports first").toBe("linked_session");
    await adminQuery(`update public.sessions set deleted_at = now() where id = $1`, [s.sessionId]);
    // Isolate the CARD clause: no bill-less path, no cash, no transfer; only the attempt (and the bill the guard stamped) remain.
    expect(await blocking(s)).toBe("payment_state");
    expect(await revert(s)).toBe("blocked_payment_state");
  });

  it("a live bill alone (nothing paid yet) blocks: reverting would strand the bill", async () => {
    const s = await repairable();
    await ensure(s);
    expect(await blocking(s)).toBe("payment_state");
    expect(await revert(s)).toBe("blocked_payment_state");
  });

  it("a visit with NO bill still reverts exactly as before (completed -> confirmed)", async () => {
    const s = await repairable();
    expect(await blocking(s)).toBeNull();
    expect(await revert(s)).toBe("ok");
    expect(await status(s)).toBe("confirmed");
  });

  it("the other classes keep their order: a linked session still reports linked_session before payment_state", async () => {
    const s = await visit({ withSession: true });
    await ensure(s);
    await cash(s, 1000);
    expect(await blocking(s)).toBe("linked_session");
  });

  it("another studio's money never blocks this visit (scoped by studio and visit)", async () => {
    const a = await repairable();
    const b = await repairable();
    await ensure(b);
    await cash(b, 1000);
    expect(await blocking(a)).toBeNull();
  });

  it("the helper stays service_role only", async () => {
    const f = "public.appointment_has_blocking_dependents(uuid,uuid)";
    const r = await adminQuery(
      `select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s, has_function_privilege('public',$1,'execute') p`,
      [f],
    );
    expect(r.rows[0]).toEqual({ a: false, u: false, s: true, p: false });
  });
});
