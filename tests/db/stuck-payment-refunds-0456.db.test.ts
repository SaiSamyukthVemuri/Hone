import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0456 (HON-123): a partial card refund written pending_stripe before its Stripe call must be visible to the service-role sweep, and to nobody else.
type Row = Record<string, unknown>;
const created: string[] = [];
afterAll(async () => {
  await adminQuery(`delete from public.ops_alerts where id = any($1::uuid[])`, [alerted]).catch(() => undefined);
  for (const id of created) {
    await adminQuery(`alter table public.payment_refunds disable trigger payment_refunds_guard_trg`).catch(() => undefined);
    await adminQuery(`delete from public.payment_refunds where studio_id = $1`, [id]).catch(() => undefined);
    await adminQuery(`alter table public.payment_refunds enable trigger payment_refunds_guard_trg`).catch(() => undefined);
    await cleanupPaymentScenario(id).catch(() => undefined);
  }
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});
const tok = () => randomUUID().replace(/-/g, "").slice(0, 16);
async function pendingRefund(): Promise<{ s: PaymentScenario; attempt: string; refund: string }> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  await asUser(s.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  const attempt = (await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,10000,'cad','succeeded',false,
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $6,$7,now(),$8 returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, `pi_test_${tok()}`, `ch_test_${tok()}`, randomUUID()],
  )).rows[0].id as string;
  const r = (await asUser(s.practitionerUserId, (q) => q(`select * from public.request_payment_refund($1,$2,$3,null,4000,'payment_reversal','synthetic private reason',$4)`, [s.studioId, s.appointmentId, attempt, randomUUID()]))).rows[0];
  expect(r.result).toBe("requested");
  return { s, attempt, refund: r.refund_id as string };
}
const alerted: string[] = [];
const alert = async (refund: string, stuckReason: string, studioId: string | null = null, event = "payment_refund_needs_manual_review") => {
  const id = (await adminQuery(
    `insert into public.ops_alerts (severity, event, message, studio_id, safe_details) values ('critical', $1, 'synthetic', $2, jsonb_build_object('payment_refund_id', $3::text, 'stuck_reason', $4::text)) returning id`,
    [event, studioId, refund, stuckReason],
  )).rows[0].id as string;
  alerted.push(id);
};
const later = () => new Date(Date.now() + 60_000).toISOString();
const earlier = () => new Date(Date.now() - 3600_000).toISOString();
const list = (before: string, id: string, limit = 1000) =>
  asRole("service_role", (q) => q(`select * from public.list_stuck_payment_refunds($1::timestamptz, $2) where id = $3`, [before, limit, id])).then((r) => r.rows as Row[]);

describe("0456 list_stuck_payment_refunds", () => {
  it("a refund left pending_stripe before the Stripe call is listed for the service role, with ids and money only, never the reason", async () => {
    const { s, attempt, refund } = await pendingRefund();
    const rows = await list(later(), refund);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(["amount_cents", "appointment_id", "attempt_id", "currency", "id", "legacy", "requested_at", "stripe_refund_id", "studio_id"]);
    expect(rows[0]).toMatchObject({ studio_id: s.studioId, attempt_id: attempt, appointment_id: s.appointmentId, amount_cents: 4000, currency: "cad", stripe_refund_id: null, legacy: false });
    expect(JSON.stringify(rows)).not.toContain("synthetic private reason");
  });
  it("NEGATIVE: a pending refund newer than the cutoff is not listed", async () => {
    const { refund } = await pendingRefund();
    expect(await list(earlier(), refund)).toEqual([]);
  });
  it("a refund Stripe accepted (id recorded) but never settled stays listed with its Stripe id; once settled it is gone", async () => {
    const { refund } = await pendingRefund();
    const re = `re_${tok()}`;
    await adminQuery(`select * from public.record_refund_sent($1,$2)`, [refund, re]);
    expect((await list(later(), refund))[0]).toMatchObject({ stripe_refund_id: re });
    await adminQuery(`select * from public.finish_payment_refund($1,'succeeded',$2,'succeeded',null,null,null)`, [refund, re]);
    expect(await list(later(), refund)).toEqual([]);
  });
  it("a failed refund is not listed", async () => {
    const { refund } = await pendingRefund();
    await adminQuery(`select * from public.finish_payment_refund($1,'failed',null,null,'card_declined','Stripe refused this refund.',null)`, [refund]);
    expect(await list(later(), refund)).toEqual([]);
  });
  it("the limit is honoured and capped, and a null cutoff lists nothing", async () => {
    const { refund } = await pendingRefund();
    expect(await list(later(), refund, 0)).toEqual([]);
    const capped = await asRole("service_role", (q) => q(`select count(*)::int n from public.list_stuck_payment_refunds($1::timestamptz, 100000)`, [later()]));
    expect(capped.rows[0].n).toBeLessThanOrEqual(1000);
    const nul = await asRole("service_role", (q) => q(`select count(*)::int n from public.list_stuck_payment_refunds(null, 10)`));
    expect(nul.rows[0].n).toBe(0);
  });
  it("a refund already alerted for its CURRENT stuck reason is skipped, so a backlog past the limit still reaches every refund on later runs", async () => {
    const { s, refund } = await pendingRefund();
    const other = await pendingRefund();
    await alert(other.refund, "refund_stuck_not_sent");
    await alert(refund, "refund_stuck_unsettled");
    expect(await list(later(), refund)).toHaveLength(1);
    await alert(refund, "refund_stuck_not_sent", s.studioId);
    expect(await list(later(), refund)).toEqual([]);
    const re = `re_${tok()}`;
    await adminQuery(`select * from public.record_refund_sent($1,$2)`, [refund, re]);
    expect((await list(later(), refund))[0]).toMatchObject({ stripe_refund_id: re });
    await alert(refund, "refund_stuck_unsettled");
    expect(await list(later(), refund)).toEqual([]);
    expect(await list(later(), other.refund)).toEqual([]);
  });
  it("NEGATIVE: an alert under another event does not hide a stuck refund", async () => {
    const { refund } = await pendingRefund();
    await alert(refund, "refund_stuck_not_sent", null, "some_other_event");
    expect(await list(later(), refund)).toHaveLength(1);
  });
  it("only the service role may call it: anon, authenticated and the studio owner are refused", async () => {
    const { s } = await pendingRefund();
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.list_stuck_payment_refunds(now(), 10)`))).rejects.toThrow(/permission denied/);
    }
    await expect(asUser(s.practitionerUserId, (q) => q(`select * from public.list_stuck_payment_refunds(now(), 10)`))).rejects.toThrow(/permission denied/);
  });
  it("the service role still has no direct read of payment_refunds (the function is the only path)", async () => {
    await expect(asRole("service_role", (q) => q(`select id from public.payment_refunds limit 1`))).rejects.toThrow(/permission denied/);
  });
  it("grants are exactly service_role EXECUTE, and the function is SECURITY DEFINER with a pinned search_path", async () => {
    const r = (await adminQuery(
      `select p.prosecdef, p.proconfig, p.provolatile,
              has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
              has_function_privilege('service_role', p.oid, 'execute') svc, has_function_privilege('public', p.oid, 'execute') pub
         from pg_proc p where p.oid = 'public.list_stuck_payment_refunds(timestamptz,integer)'::regprocedure`,
    )).rows[0];
    expect(r).toMatchObject({ prosecdef: true, provolatile: "s", anon: false, auth: false, svc: true, pub: false });
    expect(r.proconfig).toEqual(["search_path=pg_catalog, pg_temp"]);
  });
});
