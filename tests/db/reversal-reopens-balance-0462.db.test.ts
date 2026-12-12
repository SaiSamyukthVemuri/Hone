import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, asUser, closePool, resolveLocalDbUrl, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

type Row = Record<string, unknown> & { result?: string; refund_id?: string; status?: string; outstanding_cents?: number; refunded_cents?: number };
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const created: string[] = [];
async function visit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  return s;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});
const owner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const ensure = (s: PaymentScenario) => owner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
const pay = (s: PaymentScenario, method: string, cents: number) =>
  owner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,$3,$4,$5,null)`, [s.studioId, s.appointmentId, method, cents, randomUUID()])).then((r) => r.rows[0]);
const position = (s: PaymentScenario) => owner(s, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);
const outstanding = async (s: PaymentScenario) => Number((await position(s)).outstanding_cents);
let seq = 0;
const tok = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().slice(0, 6)}`;
const cardRow = (s: PaymentScenario, cents: number, status: "ready" | "succeeded" = "succeeded") =>
  adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad',$7,true,'acct_synthetic_live',
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $8,$9,$10,$11 returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, status,
     status === "succeeded" ? `pi_test_${tok()}` : null, status === "succeeded" ? `ch_test_${tok()}` : null, status === "succeeded" ? new Date().toISOString() : null, randomUUID()],
  ).then((r) => r.rows[0].id as string);
const refund = (s: PaymentScenario, target: { attempt?: string; external?: string }, cents: number, o: { kind?: string; reason?: string; submission?: string } = {}) =>
  owner(s, (q) => q(`select * from public.request_payment_refund($1,$2,$3,$4,$5,$6,$7,$8)`,
    [s.studioId, s.appointmentId, target.attempt ?? null, target.external ?? null, cents, o.kind ?? "payment_reversal", o.reason ?? "client asked for it back", o.submission ?? randomUUID()])).then((r) => r.rows[0]);
const finish = (refundId: string, outcome: "succeeded" | "failed") => outcome === "succeeded"
  ? adminQuery(`select * from public.finish_payment_refund($1,'succeeded',$2,'succeeded',null,null,null)`, [refundId, `re_test_${tok()}`]).then((r) => r.rows[0])
  : adminQuery(`select * from public.finish_payment_refund($1,'failed',null,null,'card_declined','x',null)`, [refundId]).then((r) => r.rows[0]);
const refundRow = (id: string) => adminQuery(`select * from public.payment_refunds where id = $1`, [id]).then((r) => r.rows[0]);
const decide = (s: PaymentScenario, refundId: string, decision: string) =>
  owner(s, (q) => q(`select * from public.decide_payment_reversal($1,$2,$3)`, [s.studioId, refundId, decision])).then((r) => r.rows[0]);
// The owner's record-time choice: request_payment_refund, then decide_payment_reversal for a client payer (as the server action does).
const clientReversal = async (s: PaymentScenario, target: { attempt?: string; external?: string }, cents: number, o: { submission?: string } = {}) => {
  const r = await refund(s, target, cents, o);
  expect(await decide(s, r.refund_id!, "client_owes")).toMatchObject({ result: "decided", decision: "client_owes" });
  return r;
};
const billedOutstandingRow = (s: PaymentScenario) => adminQuery(
  `select coalesce(sum(r.amount_cents) filter (where r.status = 'succeeded' and (r.kind = 'price_reduction' or r.reversal_decision = 'client_owes')), 0)::int as added_back
     from public.payment_refunds r where r.studio_id = $1 and r.appointment_id = $2`, [s.studioId, s.appointmentId]).then((r) => Number(r.rows[0].added_back));

describe("0462 LIABILITY RULE (Sam, 12 Dec 2026): insurer-owed money never becomes client-owed automatically", () => {
  it("every reversal recorded in Hone starts payer_unknown and reopens NOTHING, cash at once and card once succeeded", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 12500);
    const a = await cardRow(s, 10000);
    const rc = await refund(s, { external: cash.payment_id as string }, 4000);
    expect(rc).toMatchObject({ result: "requested", status: "succeeded" });
    const ra = await refund(s, { attempt: a }, 3000);
    await finish(ra.refund_id!, "succeeded");
    for (const id of [rc.refund_id!, ra.refund_id!]) expect(await refundRow(id)).toMatchObject({ reversal_decision: "payer_unknown", reversal_decided_at: null, reversal_decided_by_practitioner_id: null });
    expect(await position(s)).toMatchObject({ outstanding_cents: 0, refunded_cents: 7000, test_card_room_cents: 0 });
    await expect(pay(s, "paid_cash", 1)).resolves.toMatchObject({ result: "exceeds_balance" });
    await expect(cardRow(s, 1, "ready")).rejects.toThrow();
  });
  it("an insurer reversal does not change the client's outstanding balance, and stays open for the owner", async () => {
    const s = await visit();
    await ensure(s);
    const other = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: other.payment_id as string }, 5000);
    expect(await decide(s, r.refund_id!, "paid_by_insurer")).toMatchObject({ result: "decided", decision: "paid_by_insurer" });
    expect(await refundRow(r.refund_id!)).toMatchObject({ reversal_decision: "paid_by_insurer", reversal_decided_by_practitioner_id: s.practitionerId });
    expect(await outstanding(s)).toBe(0);
    expect(await billedOutstandingRow(s)).toBe(0);
    await expect(pay(s, "paid_cash", 1)).resolves.toMatchObject({ result: "exceeds_balance" });
  });
  it("an unknown-payer reversal requires reconciliation: only the owner's explicit decision moves it, once", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: cash.payment_id as string }, 5000);
    expect(await outstanding(s)).toBe(0);
    expect(await decide(s, r.refund_id!, "client_does_not_owe")).toMatchObject({ result: "decided" });
    expect(await outstanding(s)).toBe(0);
    expect(await decide(s, r.refund_id!, "client_owes")).toMatchObject({ result: "decision_final", decision: "client_does_not_owe" });
    expect(await decide(s, r.refund_id!, "client_does_not_owe")).toMatchObject({ result: "already_decided" });
    expect(await outstanding(s)).toBe(0);
  });
  it("an insurer reversal the owner later decides the client owes reopens then, never before", async () => {
    const s = await visit();
    await ensure(s);
    const other = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: other.payment_id as string }, 5000);
    await decide(s, r.refund_id!, "paid_by_insurer");
    expect(await outstanding(s)).toBe(0);
    expect(await decide(s, r.refund_id!, "client_owes")).toMatchObject({ result: "decided" });
    expect(await outstanding(s)).toBe(5000);
  });
  it("a client reversal still reopens", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    await clientReversal(s, { external: cash.payment_id as string }, 4000);
    expect(await outstanding(s)).toBe(4000);
  });
  it("the decision is the database's to keep: no caller sets it on insert, no update skips the command's rules", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const reduction = await refund(s, { external: cash.payment_id as string }, 1000, { kind: "price_reduction" });
    expect((await refundRow(reduction.refund_id!)).reversal_decision).toBeNull();
    expect(await decide(s, reduction.refund_id!, "client_owes")).toMatchObject({ result: "not_a_reversal" });
    await expect(adminQuery(`update public.payment_refunds set reversal_decision = 'client_owes', reversal_decided_by_practitioner_id = $2 where id = $1`, [reduction.refund_id, s.practitionerId]))
      .rejects.toThrow(/moves once from an open state/);
    const r = await clientReversal(s, { external: cash.payment_id as string }, 1000);
    for (const to of ["payer_unknown", "paid_by_insurer", "client_does_not_owe"]) {
      await expect(adminQuery(`update public.payment_refunds set reversal_decision = $2 where id = $1`, [r.refund_id, to])).rejects.toThrow(/moves once from an open state/);
    }
    await expect(adminQuery(`update public.payment_refunds set reversal_decided_at = now() - interval '1 day' where id = $1`, [r.refund_id])).rejects.toThrow(/written with the decision/);
    const open = await refund(s, { external: cash.payment_id as string }, 1000);
    await expect(adminQuery(`update public.payment_refunds set reversal_decision = 'client_owes' where id = $1`, [open.refund_id])).rejects.toThrow(/reversal_decided_check/);
  });
  it("owner only: another studio's owner cannot decide, and a bad decision is refused; only authenticated may execute", async () => {
    const s = await visit();
    const other = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: cash.payment_id as string }, 3000);
    for (const bad of ["payer_unknown", "CLIENT_OWES", "", null]) expect(await decide(s, r.refund_id!, bad as string)).toMatchObject({ result: "invalid_input" });
    expect(await owner(other, (q) => q(`select * from public.decide_payment_reversal($1,$2,$3)`, [s.studioId, r.refund_id, "client_owes"])).catch((e: Error) => ({ error: e.message })))
      .not.toMatchObject({ result: "decided" });
    expect(await owner(other, (q) => q(`select * from public.decide_payment_reversal($1,$2,$3)`, [other.studioId, r.refund_id, "client_owes"])).then((x) => x.rows[0])).toMatchObject({ result: "not_found" });
    expect((await refundRow(r.refund_id!)).reversal_decision).toBe("payer_unknown");
    expect(await outstanding(s)).toBe(0);
    const grants = await adminQuery(`select has_function_privilege('anon', 'public.decide_payment_reversal(uuid,uuid,text)', 'execute') a,
                                            has_function_privilege('service_role', 'public.decide_payment_reversal(uuid,uuid,text)', 'execute') sr,
                                            has_function_privilege('authenticated', 'public.decide_payment_reversal(uuid,uuid,text)', 'execute') au`);
    expect(grants.rows[0]).toEqual({ a: false, sr: false, au: true });
  });
  it("a same-studio colleague who is not the owner is refused: not_owner, and nothing is decided, written or reopened", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: cash.payment_id as string }, 3000);
    const mate = await seedMember({ studioId: s.studioId } as never, "reversal-colleague");
    for (const d of ["client_owes", "paid_by_insurer", "client_does_not_owe"]) {
      const out = await asUser(mate.userId, ((q: Q) => q(`select * from public.decide_payment_reversal($1,$2,$3)`, [s.studioId, r.refund_id, d])) as never) as { rows: Row[] };
      expect(out.rows[0]).toMatchObject({ result: "not_owner", decision: null });
    }
    expect(await refundRow(r.refund_id!)).toMatchObject({ reversal_decision: "payer_unknown", reversal_decided_at: null, reversal_decided_by_practitioner_id: null });
    expect((await adminQuery(`select count(*)::int n from public.appointment_audit where appointment_id = $1 and action = 'payment_reversal_decided'`, [s.appointmentId])).rows[0].n).toBe(0);
    expect(await outstanding(s)).toBe(0);
  });
  it("RULING 2: the Needs attention read (the loader's exact filter) returns the open reversal to the owner only, and clears once decided", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const r = await refund(s, { external: cash.payment_id as string }, 3000);
    const mate = await seedMember({ studioId: s.studioId } as never, "attention-colleague");
    const read = (userId: string) => asUser(userId, ((q: Q) => q(
      `select id from public.payment_refunds where studio_id = $1 and kind = 'payment_reversal' and status = 'succeeded' and legacy = false and reversal_decision = 'payer_unknown'`,
      [s.studioId])) as never) as Promise<{ rows: Row[] }>;
    expect((await read(s.practitionerUserId)).rows.map((x) => x.id)).toEqual([r.refund_id]);
    expect((await read(mate.userId)).rows).toEqual([]);
    expect((await asUser(mate.userId, ((q: Q) => q(`select count(*)::int n from public.payment_refunds where studio_id = $1`, [s.studioId])) as never) as { rows: Row[] }).rows[0].n).toBe(0);
    expect(await decide(s, r.refund_id!, "paid_by_insurer")).toMatchObject({ result: "decided" });
    expect((await read(s.practitionerUserId)).rows).toEqual([]);
  });
  it("RULING 3: a reversal and every decision write no email, text, portal message or notification and start no card charge", async () => {
    const s = await visit();
    await ensure(s);
    const outbox = async () => {
      const n: Record<string, number> = {};
      for (const t of ["email_outbound_messages", "sms_outbound_messages", "client_portal_messages", "practitioner_notifications", "payment_charge_attempts"]) {
        n[t] = Number((await adminQuery(`select count(*)::int n from public.${t} where studio_id = $1`, [s.studioId])).rows[0].n);
      }
      return n;
    };
    const cash = await pay(s, "paid_cash", 12500);
    const a = await cardRow(s, 10000);
    const before = await outbox();
    const rc = await refund(s, { external: cash.payment_id as string }, 4000);
    const ra = await refund(s, { attempt: a }, 3000);
    await finish(ra.refund_id!, "succeeded");
    expect(await decide(s, rc.refund_id!, "paid_by_insurer")).toMatchObject({ result: "decided" });
    expect(await decide(s, rc.refund_id!, "client_owes")).toMatchObject({ result: "decided" });
    expect(await decide(s, ra.refund_id!, "client_does_not_owe")).toMatchObject({ result: "decided" });
    expect(await outbox()).toEqual(before);
  });
  it("a failed refund takes no decision; a decision on a pending card refund reopens only once it succeeds", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    const failed = await refund(s, { attempt: a }, 5000);
    await finish(failed.refund_id!, "failed");
    expect(await decide(s, failed.refund_id!, "client_owes")).toMatchObject({ result: "refund_failed" });
    const pending = await clientReversal(s, { attempt: a }, 5000);
    expect(await outstanding(s)).toBe(0);
    await finish(pending.refund_id!, "succeeded");
    expect(await outstanding(s)).toBe(5000);
  });
});

describe("0462 PRODUCT RULE (Sam, 12 Dec 2026): a client-owed payment reversal reopens the balance only once it SUCCEEDS", () => {
  it("a card reversal: pending reopens nothing, failed reopens nothing, succeeded reopens exactly its amount", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    expect(await outstanding(s)).toBe(0);
    const failed = await clientReversal(s, { attempt: a }, 5000);
    expect(failed.status).toBe("pending_stripe");
    expect(await outstanding(s)).toBe(0);
    await finish(failed.refund_id!, "failed");
    expect(await outstanding(s)).toBe(0);
    const ok = await clientReversal(s, { attempt: a }, 5000);
    expect(await outstanding(s)).toBe(0);
    await finish(ok.refund_id!, "succeeded");
    expect(await position(s)).toMatchObject({ outstanding_cents: 5000, refunded_cents: 5000 });
  });
  it("a refund that succeeded can never move to failed, so a reopened balance cannot be left open by a later failure", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    const r = await clientReversal(s, { attempt: a }, 5000);
    await finish(r.refund_id!, "succeeded");
    await expect(adminQuery(`update public.payment_refunds set status = 'failed' where id = $1`, [r.refund_id])).rejects.toThrow(/a settled refund is final/);
    expect(await finish(r.refund_id!, "failed")).toMatchObject({ result: "already_settled" });
    expect(await outstanding(s)).toBe(5000);
  });
});

describe("0462 no double charge: the reopened amount can be collected once and no more", () => {
  it("after a $50 client reversal succeeds, $50.01 is refused, $50 is accepted, then nothing more fits (cash and card)", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    const r = await clientReversal(s, { attempt: a }, 5000);
    await finish(r.refund_id!, "succeeded");
    await expect(pay(s, "paid_cash", 5001)).resolves.toMatchObject({ result: "exceeds_balance" });
    await expect(cardRow(s, 5001, "ready")).rejects.toThrow();
    await expect(pay(s, "paid_cash", 5000)).resolves.toMatchObject({ result: "recorded" });
    expect(await outstanding(s)).toBe(0);
    await expect(pay(s, "paid_cash", 1)).resolves.toMatchObject({ result: "exceeds_balance" });
    await expect(cardRow(s, 1, "ready")).rejects.toThrow();
  });
  it("a duplicate submit records one reversal and one decision, and a replayed outcome settles nothing twice: the balance reopens once", async () => {
    const s = await visit();
    await ensure(s);
    const a = await cardRow(s, 22500);
    const submission = randomUUID();
    const first = await clientReversal(s, { attempt: a }, 5000, { submission });
    const again = await refund(s, { attempt: a }, 5000, { submission });
    expect(again).toMatchObject({ result: "already_requested", refund_id: first.refund_id });
    expect(await decide(s, first.refund_id!, "client_owes")).toMatchObject({ result: "already_decided" });
    expect(await finish(first.refund_id!, "succeeded")).toMatchObject({ result: "succeeded" });
    expect(await finish(first.refund_id!, "succeeded")).toMatchObject({ result: "already_settled" });
    expect((await adminQuery(`select count(*)::int n from public.payment_refunds where studio_id = $1 and not legacy`, [s.studioId])).rows[0].n).toBe(1);
    expect(await outstanding(s)).toBe(5000);
  });
});

describe("0462 audit: who, why and who owes it", () => {
  it("a reason is required; the row records the owner, the reason, the submission, and who decided the client owes it", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    for (const reason of ["", "   "]) await expect(refund(s, { external: cash.payment_id as string }, 1000, { reason })).resolves.toMatchObject({ result: "invalid_input" });
    expect(await outstanding(s)).toBe(0);
    const submission = randomUUID();
    const r = await refund(s, { external: cash.payment_id as string }, 1000, { submission, reason: "  wrong service booked  " });
    await decide(s, r.refund_id!, "client_owes");
    const row = await refundRow(r.refund_id!);
    expect(row).toMatchObject({
      kind: "payment_reversal", reason: "wrong service booked", submission_id: submission, source: "hone", legacy: false,
      requested_by_practitioner_id: s.practitionerId, reversal_decision: "client_owes", reversal_decided_by_practitioner_id: s.practitionerId,
    });
    expect(row.reversal_decided_at).not.toBeNull();
    const audit = await adminQuery(`select details from public.appointment_audit where appointment_id = $1 and action = 'payment_reversal_decided'`, [s.appointmentId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].details).toMatchObject({ refund_id: r.refund_id, from: "payer_unknown", to: "client_owes" });
  });
  it("a reversal with no decision (every row that existed before 0462) adds nothing back, even once succeeded", async () => {
    const s = await visit();
    await ensure(s);
    const cash = await pay(s, "paid_cash", 22500);
    const r = await clientReversal(s, { external: cash.payment_id as string }, 3000);
    expect(await outstanding(s)).toBe(3000);
    const c = new Client({ connectionString: resolveLocalDbUrl() });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(`update public.payment_refunds set reversal_decision = null, reversal_decided_at = null, reversal_decided_by_practitioner_id = null where id = $1`, [r.refund_id]);
      await c.query("commit");
    } finally {
      await c.end();
    }
    expect(await outstanding(s)).toBe(0);
    expect(await decide(s, r.refund_id!, "client_owes")).toMatchObject({ result: "not_a_reversal" });
  });
});
