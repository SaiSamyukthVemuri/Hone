import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0457 (HON-122): the signed webhook settles a pending partial card refund. It runs as service_role, which holds nothing on payment_refunds
// (0393), so the row is read through read_payment_refund_for_event. Only Stripe is faked; the client, grants, functions and rows are real.
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const S = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: async () => ({ refunds: { retrieve: async () => ({ ...S.current }) } }),
}));

type Row = Record<string, unknown>;
const savedEnv = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
let settle: (typeof import("@/lib/billing/payment-refund-event-settle"))["settleHoneRefundFromEvent"];
const created: string[] = [];
beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  ({ settleHoneRefundFromEvent: settle } = await import("@/lib/billing/payment-refund-event-settle"));
});
afterAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = savedEnv.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = savedEnv.key;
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

async function pendingRefund(): Promise<{ s: PaymentScenario; attempt: string; charge: string; refund: string }> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  await asUser(s.practitionerUserId, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  const charge = `ch_test_${tok()}`;
  const attempt = (await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at, submission_id)
     select $1,'session_payment',$2,$3,$4,$5,10000,'cad','succeeded',false,
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        $6,$7,now(),$8 returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, `pi_test_${tok()}`, charge, randomUUID()],
  )).rows[0].id as string;
  const r = (await asUser(s.practitionerUserId, (q) => q(`select * from public.request_payment_refund($1,$2,$3,null,4000,'payment_reversal','synthetic private reason',$4)`, [s.studioId, s.appointmentId, attempt, randomUUID()]))).rows[0];
  expect(r.result).toBe("requested");
  return { s, attempt, charge, refund: r.refund_id as string };
}
const rowOf = async (id: string) => (await adminQuery(`select status, stripe_refund_id, stripe_refund_status from public.payment_refunds where id = $1`, [id])).rows[0] as Row;
const evt = () => ({ id: `evt_${tok()}`, created: Math.floor(Date.now() / 1000), livemode: false }) as unknown as Stripe.Event;
const stripeRefund = (id: string, charge: string, metaId: string | null, status = "succeeded") =>
  ({ id, object: "refund", amount: 4000, currency: "cad", charge, status, metadata: metaId ? { hone_payment_refund_id: metaId } : {} }) as unknown as Stripe.Refund;
const read = (role: "service_role" | "anon" | "authenticated", refundId: string | null, stripeId: string | null) =>
  asRole(role, (q) => q(`select * from public.read_payment_refund_for_event($1::uuid, $2::text)`, [refundId, stripeId])).then((r) => r.rows as Row[]);

describe("HON-122 webhook settlement on a real database (0457)", () => {
  it("a pending partial card refund named by its metadata is settled succeeded from the signed event", async () => {
    const { attempt, charge, refund } = await pendingRefund();
    const re = `re_${tok()}`;
    S.current = stripeRefund(re, charge, refund) as unknown as Record<string, unknown>;
    await expect(settle({ attemptId: attempt, event: evt(), refund: stripeRefund(re, charge, refund) })).resolves.toBe("succeeded");
    expect(await rowOf(refund)).toMatchObject({ status: "succeeded", stripe_refund_id: re, stripe_refund_status: "succeeded" });
    await expect(settle({ attemptId: attempt, event: evt(), refund: stripeRefund(re, charge, refund) })).resolves.toBe("already_settled");
  });
  it("a refund Stripe accepted (id recorded) is found by its Stripe id when the event carries no metadata, and a still-pending refund stays pending", async () => {
    const { attempt, charge, refund } = await pendingRefund();
    const re = `re_${tok()}`;
    await adminQuery(`select * from public.record_refund_sent($1,$2)`, [refund, re]);
    S.current = stripeRefund(re, charge, refund, "pending") as unknown as Record<string, unknown>;
    await expect(settle({ attemptId: attempt, event: evt(), refund: stripeRefund(re, charge, null, "pending") })).resolves.toBe("pending");
    expect(await rowOf(refund)).toMatchObject({ status: "pending_stripe", stripe_refund_id: re });
    S.current = stripeRefund(re, charge, refund, "failed") as unknown as Record<string, unknown>;
    await expect(settle({ attemptId: attempt, event: evt(), refund: stripeRefund(re, charge, null, "failed") })).resolves.toBe("failed");
    expect(await rowOf(refund)).toMatchObject({ status: "failed", stripe_refund_id: re });
  });
  it("NEGATIVE: an event for a refund Hone never wrote, with no metadata, is not Hone's and writes nothing", async () => {
    const { attempt, charge, refund } = await pendingRefund();
    await expect(settle({ attemptId: attempt, event: evt(), refund: stripeRefund(`re_${tok()}`, charge, null) })).resolves.toBe("not_hone");
    expect(await rowOf(refund)).toMatchObject({ status: "pending_stripe", stripe_refund_id: null });
  });
});

describe("0457 read_payment_refund_for_event", () => {
  it("returns the row by id, else by Stripe id, with the nine settlement fields and never the reason; nothing for two nulls", async () => {
    const { s, attempt, refund } = await pendingRefund();
    const byId = await read("service_role", refund, null);
    expect(byId).toHaveLength(1);
    expect(Object.keys(byId[0]).sort()).toEqual(["amount_cents", "attempt_id", "currency", "id", "legacy", "source", "status", "stripe_refund_id", "studio_id"]);
    expect(byId[0]).toMatchObject({ id: refund, studio_id: s.studioId, attempt_id: attempt, amount_cents: 4000, currency: "cad", status: "pending_stripe", source: "hone", legacy: false, stripe_refund_id: null });
    expect(JSON.stringify(byId)).not.toContain("synthetic private reason");
    const re = `re_${tok()}`;
    await adminQuery(`select * from public.record_refund_sent($1,$2)`, [refund, re]);
    expect((await read("service_role", null, re)).map((r) => r.id)).toEqual([refund]);
    expect(await read("service_role", randomUUID(), re)).toEqual([]);
    expect(await read("service_role", null, null)).toEqual([]);
  });
  it("only the service role may call it: anon, authenticated and the studio owner are refused", async () => {
    const { s, refund } = await pendingRefund();
    for (const role of ["anon", "authenticated"] as const) await expect(read(role, refund, null)).rejects.toThrow(/permission denied/);
    await expect(asUser(s.practitionerUserId, (q) => q(`select * from public.read_payment_refund_for_event($1::uuid, null)`, [refund]))).rejects.toThrow(/permission denied/);
  });
  it("the service role still has no direct read of payment_refunds (the function is the only path)", async () => {
    await expect(asRole("service_role", (q) => q(`select id from public.payment_refunds limit 1`))).rejects.toThrow(/permission denied/);
  });
  it("grants are exactly service_role EXECUTE, and the function is SECURITY DEFINER, stable, with a pinned search_path", async () => {
    const r = (await adminQuery(
      `select p.prosecdef, p.proconfig, p.provolatile,
              has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
              has_function_privilege('service_role', p.oid, 'execute') svc, has_function_privilege('public', p.oid, 'execute') pub
         from pg_proc p where p.oid = 'public.read_payment_refund_for_event(uuid,text)'::regprocedure`,
    )).rows[0];
    expect(r).toMatchObject({ prosecdef: true, provolatile: "s", anon: false, auth: false, svc: true, pub: false });
    expect(r.proconfig).toEqual(["search_path=pg_catalog, pg_temp"]);
  });
});
