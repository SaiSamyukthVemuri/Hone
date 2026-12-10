import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

type Row = Record<string, unknown>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const created: string[] = [];
afterAll(async () => {
  for (const id of created) {
    for (const t of ["payment_refund_failure_reviews", "payment_refunds"]) {
      await adminQuery(`alter table public.${t} disable trigger ${t}_guard_trg`).catch(() => undefined);
      await adminQuery(`delete from public.${t} where studio_id = $1`, [id]).catch(() => undefined);
      await adminQuery(`alter table public.${t} enable trigger ${t}_guard_trg`).catch(() => undefined);
    }
    await cleanupPaymentScenario(id).catch(() => undefined);
  }
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

let seq = 0;
const tok = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().replace(/-/g, "").slice(0, 8)}`;
async function visit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  return s;
}
const owner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn);
async function billed(cents = 10000) {
  const s = await visit();
  await owner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  const a = (await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad','succeeded',false,
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $7,$8,now(),$9 returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, `pi_test_${tok()}`, `ch_test_${tok()}`, randomUUID()],
  )).rows[0].id as string;
  return { s, a };
}
const request = (s: PaymentScenario, attempt: string, cents = 1000) =>
  owner(s, (q) => q(`select * from public.request_payment_refund($1,$2,$3,null,$4,'payment_reversal','synthetic',$5)`, [s.studioId, s.appointmentId, attempt, cents, randomUUID()]))
    .then((r) => r.rows[0].refund_id as string);
const fail = (refundId: string) => adminQuery(`select * from public.finish_payment_refund($1,'failed',$2,'failed','card_declined','Declined',null)`, [refundId, `re_${tok()}`]);
async function failedRefund(s: PaymentScenario, a: string) {
  const id = await request(s, a);
  await fail(id);
  return id;
}
const mark = (s: PaymentScenario, refundId: string, userId = s.practitionerUserId, studioId = s.studioId) =>
  asUser(userId, (q) => q(`select * from public.mark_payment_refund_reviewed($1,$2)`, [studioId, refundId])).then((r) => r.rows[0] as { result: string; reviewed_at: Date | null });
const marks = async (refundId: string) => (await adminQuery(`select * from public.payment_refund_failure_reviews where refund_id=$1`, [refundId])).rows;
const read = (s: PaymentScenario, userId = s.practitionerUserId) =>
  asUser(userId, (q) => q(`select * from public.get_payment_refund_failure_reviews($1,$2::uuid[])`, [s.studioId, [s.appointmentId]])).then((r) => r.rows);

describe("0443 mark_payment_refund_reviewed: the owner marks a failed refund reviewed", () => {
  it("records the owner and the time once, writes one audit row, and the reader returns the owner's name and the studio time zone", async () => {
    const { s, a } = await billed();
    const id = await failedRefund(s, a);
    const r = await mark(s, id);
    expect(r.result).toBe("reviewed");
    const rows = await marks(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].reviewed_by_practitioner_id).toBe(s.practitionerId);
    expect(Math.abs((rows[0].reviewed_at as Date).getTime() - Date.now())).toBeLessThan(60_000);
    const audit = (await adminQuery(`select action, actor_practitioner_id, details from public.appointment_audit where appointment_id=$1 and action='refund_failure_reviewed'`, [s.appointmentId])).rows;
    expect(audit).toEqual([{ action: "refund_failure_reviewed", actor_practitioner_id: s.practitionerId, details: { refund_id: id } }]);
    const name = (await adminQuery(`select display_name from public.practitioners where id=$1`, [s.practitionerId])).rows[0].display_name;
    const seen = await read(s);
    expect(seen.map((x) => [x.refund_id, x.appointment_id, x.reviewed_by_name])).toEqual([[id, s.appointmentId, name]]);
    expect(typeof seen[0].studio_time_zone).toBe("string");
  });

  it("a second mark changes nothing: already_reviewed with the first time", async () => {
    const { s, a } = await billed();
    const id = await failedRefund(s, a);
    const first = await mark(s, id);
    const again = await mark(s, id);
    expect(again.result).toBe("already_reviewed");
    expect((again.reviewed_at as Date).getTime()).toBe((first.reviewed_at as Date).getTime());
    expect(await marks(id)).toHaveLength(1);
  });

  it("only the owner can mark: a colleague gets not_owner, a stranger and an inactive member are refused, anon has no execute; nothing is written", async () => {
    const { s, a } = await billed();
    const id = await failedRefund(s, a);
    const mate = await seedMember({ studioId: s.studioId } as never, "colleague");
    expect((await mark(s, id, mate.userId)).result).toBe("not_owner");
    const other = await visit();
    await expect(mark(s, id, other.practitionerUserId)).rejects.toThrow(/Inactive practitioners cannot edit sessions/);
    expect((await mark(other, id, other.practitionerUserId)).result).toBe("not_found");
    const gone = await seedMember({ studioId: s.studioId } as never, "inactive");
    await adminQuery(`update public.practitioners set active=false where id=$1`, [gone.practitionerId]);
    await expect(mark(s, id, gone.userId)).rejects.toThrow(/Inactive practitioners cannot edit sessions/);
    await expect(asRole("anon", (q) => q(`select * from public.mark_payment_refund_reviewed($1,$2)`, [s.studioId, id]))).rejects.toThrow(/permission denied/);
    expect(await marks(id)).toHaveLength(0);
    expect(await read(s, mate.userId)).toEqual([]);
  });

  it("only a failed refund can be marked", async () => {
    const { s, a } = await billed();
    const pending = await request(s, a);
    expect((await mark(s, pending)).result).toBe("not_failed");
    await adminQuery(`select * from public.finish_payment_refund($1,'succeeded',$2,'succeeded',null,null,null)`, [pending, `re_${tok()}`]);
    expect((await mark(s, pending)).result).toBe("not_failed");
    expect((await mark(s, randomUUID())).result).toBe("not_found");
    expect(await marks(pending)).toHaveLength(0);
  });

  it("a mark is immutable: no update or delete, even as the table owner; no direct write by the owner", async () => {
    const { s, a } = await billed();
    const id = await failedRefund(s, a);
    await mark(s, id);
    await expect(adminQuery(`update public.payment_refund_failure_reviews set reviewed_at = now() - interval '1 day' where refund_id=$1`, [id])).rejects.toThrow(/final/);
    await expect(adminQuery(`delete from public.payment_refund_failure_reviews where refund_id=$1`, [id])).rejects.toThrow(/final/);
    await expect(owner(s, (q) => q(`update public.payment_refund_failure_reviews set reviewed_at = now() where refund_id=$1`, [id]))).rejects.toThrow(/permission denied/);
    await expect(owner(s, (q) => q(`delete from public.payment_refund_failure_reviews where refund_id=$1`, [id]))).rejects.toThrow(/permission denied/);
    await expect(owner(s, (q) => q(`insert into public.payment_refund_failure_reviews (studio_id, refund_id, reviewed_by_practitioner_id) values ($1,$2,$3)`, [s.studioId, id, s.practitionerId]))).rejects.toThrow(/permission denied/);
    await expect(adminQuery(`insert into public.payment_refund_failure_reviews (studio_id, refund_id, stripe_refund_id, reviewed_by_practitioner_id) values ($1,$2,'re_other',$3)`, [s.studioId, id, s.practitionerId])).rejects.toThrow(/does not match a failed refund/);
    expect(await marks(id)).toHaveLength(1);
  });

  it("a later refund on the same payment that fails again needs its own mark", async () => {
    const { s, a } = await billed();
    const first = await failedRefund(s, a);
    await mark(s, first);
    const second = await failedRefund(s, a);
    expect((await read(s)).map((x) => x.refund_id)).toEqual([first]);
    expect((await mark(s, second)).result).toBe("reviewed");
    expect((await read(s)).map((x) => x.refund_id).sort()).toEqual([first, second].sort());
  });

  it("an older (legacy) refund row is rewritten in place by a later failure: the old mark stops counting and the new failure can be marked", async () => {
    const { s, a } = await billed();
    const failOnAttempt = (re: string, evt: string) => adminQuery(
      `update public.payment_charge_attempts set refund_status='failed', refund_amount_cents=amount_cents, stripe_refund_id=$2, stripe_refund_status='failed', stripe_refund_event_id=$3, stripe_refund_event_created=extract(epoch from now())::bigint where id=$1`,
      [a, re, evt]);
    await failOnAttempt(`re_${tok()}`, `evt_${tok()}`);
    const legacy = (await adminQuery(`select id from public.payment_refunds where attempt_id=$1 and legacy`, [a])).rows[0].id as string;
    expect((await mark(s, legacy)).result).toBe("reviewed");
    expect((await read(s)).map((x) => x.refund_id)).toEqual([legacy]);
    await failOnAttempt(`re_${tok()}`, `evt_${tok()}`);
    expect((await adminQuery(`select id from public.payment_refunds where attempt_id=$1 and legacy`, [a])).rows[0].id).toBe(legacy);
    expect(await read(s)).toEqual([]);
    expect((await mark(s, legacy)).result).toBe("reviewed");
    expect(await marks(legacy)).toHaveLength(2);
    expect((await read(s)).map((x) => x.refund_id)).toEqual([legacy]);
  });
});
