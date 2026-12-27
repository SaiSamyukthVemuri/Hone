import { createHmac, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PLATFORM_FEE_WORDING_VERSION } from "@/lib/billing/platform-fee-copy";
import { adminQuery, closePool, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// HON-90: the application's own fee code against the real database and REST layer (column grants, commands, row-level security). Only Stripe is simulated.
const API = process.env.E2E_SUPABASE_URL ?? "http://127.0.0.1:54321";
// The local stack's well-known development signing secret. Not a real secret.
const SECRET = process.env.HONE_LOCAL_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
const jwt = (claims: Record<string, unknown>) => {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({ iss: "supabase-demo", exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}`;
  return `${body}.${createHmac("sha256", SECRET).update(body).digest("base64url")}`;
};
const rest = (claims: Record<string, unknown>): SupabaseClient =>
  createClient(API, jwt({ role: "anon" }), { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${jwt(claims)}` } } });
const s = vi.hoisted(() => ({ refunds: [] as Array<Record<string, unknown>>, returns: [] as Array<{ id: string; amount: number; created: number; metadata: Record<string, string> }>, keys: new Map<string, string>(), fee: 0, feeId: "fee_db", currency: "usd", disputes: [] as Array<Record<string, unknown>> }));
const stripe = vi.hoisted(() => ({
  charges: { retrieve: async () => ({ disputed: s.disputes.length > 0, application_fee_amount: s.fee, application_fee: { id: s.feeId, amount: s.fee, currency: s.currency } }) },
  disputes: { list: async () => ({ data: s.disputes, has_more: false }) },
  refunds: { list: async () => ({ data: s.refunds, has_more: false }) },
  applicationFees: {
    listRefunds: async () => ({ data: [...s.returns], has_more: false }),
    createRefund: async (_id: string, p: { amount: number; metadata: Record<string, string> }, o: { idempotencyKey: string }) => {
      const id = s.keys.get(o.idempotencyKey) ?? `fr_${s.returns.length + 1}`;
      if (!s.keys.has(o.idempotencyKey)) { s.keys.set(o.idempotencyKey, id); s.returns.push({ id, amount: p.amount, created: 1766500000 + s.returns.length, metadata: p.metadata }); }
      return s.returns.find((r) => r.id === id);
    },
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => rest({ role: "service_role" }) }));
// The words are a draft until the owner of Hone approves them, and the database refuses a draft: so this suite names a final version.
vi.mock("@/lib/billing/platform-fee-copy", async (actual) => ({ ...(await actual<typeof import("@/lib/billing/platform-fee-copy")>()), PLATFORM_FEE_WORDING_VERSION: "v-test" }));
vi.stubEnv("HONE_PLATFORM_FEE", "on");
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/webhook-platform", () => ({ webhookStripe: () => stripe }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: async () => stripe }));
const { readPlatformFeeStatus } = await import("@/lib/billing/platform-fee-acceptance");
const { settlePlatformFeeForEvent, checkPlatformFees, checkLostDisputes } = await import("@/lib/billing/platform-fee-settlement");

let us: PaymentScenario; let ca: PaymentScenario; let caOn: PaymentScenario;
let payment: { id: string; amount_cents: number; stripe_charge_id: string; stripe_account_id: string };
const admin = () => rest({ role: "service_role" });
const claim = async (sc: PaymentScenario, id: string) =>
  (await admin().rpc("claim_session_payment_with_platform_fee", { p_attempt_id: id, p_practitioner_id: sc.practitionerId, p_idempotency_key: `key-${id}` })).data;
const setFee = async (sc: PaymentScenario, enabled: boolean, wording: string | null = PLATFORM_FEE_WORDING_VERSION) =>
  (await admin().rpc("set_studio_platform_fee", {
    p_studio_id: sc.studioId, p_enabled: enabled, p_fee_bps: 50, p_actor: "operator:test", p_reason: "test", p_verification_reference: "test", p_wording_version: wording,
  })).data;
const accept = async (sc: PaymentScenario) =>
  (await admin().rpc("accept_studio_platform_fee", { p_studio_id: sc.studioId, p_practitioner_id: sc.practitionerId, p_fee_bps: 50, p_wording_version: PLATFORM_FEE_WORDING_VERSION })).data;
const row = async () => (await adminQuery(`select platform_fee_bps bps, platform_fee_cents cents, platform_fee_refunded_cents returned, stripe_application_fee_id fee_id, platform_fee_checked_at is not null checked from public.payment_charge_attempts where id=$1`, [payment.id])).rows[0];
/** The whole row, as the webhook handler and the refund load it: this also shows that service_role may read every column. */
const loaded = async () => {
  const { data, error } = await admin().from("payment_charge_attempts").select("*").eq("id", payment.id).single();
  expect(error).toBeNull();
  return data;
};
const event = () => ({ id: "evt_db", type: "charge.refunded", data: { object: { object: "charge", id: payment.stripe_charge_id, currency: "usd" } } }) as unknown as Stripe.Event;

beforeAll(async () => {
  us = await seedEligibleQuickCheckoutScenario({ label: "fee-us", attempt: "ready", country: "US" });
  ca = await seedEligibleQuickCheckoutScenario({ label: "fee-ca", attempt: "ready" });
  caOn = await seedEligibleQuickCheckoutScenario({ label: "fee-ca-on", attempt: "ready" });
  await adminQuery(`update public.payment_charge_attempts set stripe_livemode = true where studio_id = $1`, [us.studioId]);
  payment = (await adminQuery(`select id, amount_cents, stripe_charge_id, stripe_account_id from public.payment_charge_attempts where studio_id=$1`, [us.studioId])).rows[0] as typeof payment;
}, 120_000);
afterAll(async () => {
  for (const sc of [us, ca, caOn]) await cleanupPaymentScenario(sc.studioId).catch(() => undefined);
  await closePool();
});

describe("from the owner's acceptance to the last refund", () => {
  it("nothing accepted, accepted, switched on: only the last one lets a live payment through, with its fee", async () => {
    expect([await readPlatformFeeStatus(ca.studioId), await readPlatformFeeStatus(us.studioId)]).toEqual(["cad", "usd"].map((currency) => ({ kind: "needs_acceptance", currency, required: true, startsNow: true })));
    expect(await setFee(us, false, "draft-1")).toBe("refused_draft_wording");
    expect(await setFee(us, false)).toBe("ok");
    expect(await readPlatformFeeStatus(us.studioId)).toEqual({ kind: "needs_acceptance", currency: "usd", required: true, startsNow: true });
    expect(await claim(us, payment.id)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await accept(us)).toBe("ok");
    expect(await readPlatformFeeStatus(us.studioId)).toMatchObject({ kind: "accepted", enabled: false });
    expect(await claim(us, payment.id)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await setFee(us, true)).toBe("ok");
    const both = await Promise.all([claim(us, payment.id), claim(us, payment.id)]);
    expect(both.map((r) => r.result).sort()).toEqual(["already_pending", "claimed"]);
    expect(both.map((r) => r.platform_fee_cents)).toEqual([113, 113]);
    expect(await row()).toEqual({ bps: 50, cents: 113, returned: null, fee_id: null, checked: false });
    // The rest of this file runs in test mode, as the local application does.
    payment.stripe_charge_id = `ch_${payment.id}`;
    await adminQuery(`update public.payment_charge_attempts set status='succeeded', stripe_payment_intent_id=$2, stripe_charge_id=$3, charged_at=now(), stripe_livemode=false where id=$1`, [payment.id, `pi_${payment.id}`, payment.stripe_charge_id]);
  });

  it("the daily check records Stripe's fee once", async () => {
    s.fee = 113;
    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    expect((await checkPlatformFees(later)).settled).toBeGreaterThanOrEqual(1);
    expect(await row()).toMatchObject({ returned: 0, fee_id: "fee_db", checked: true });
  });

  it("a refund on Hone's own record is never taken for a Dashboard refund, even without its metadata", async () => {
    await adminQuery(
      `insert into public.payment_refunds (studio_id, appointment_id, attempt_id, amount_cents, currency, kind, reason, status, submission_id, stripe_refund_id, requested_by_practitioner_id)
       values ($1,$2,$3,2000,'usd','payment_reversal','synthetic','pending_stripe',$4,'re_hone',$5)`,
      [us.studioId, us.appointmentId, payment.id, randomUUID(), us.practitionerId],
    );
    expect((await admin().rpc("platform_fee_hone_refund_ids", { p_attempt_id: payment.id })).data).toEqual(["re_hone"]);
    s.refunds.push({ id: "re_hone", amount: 2000, created: 1, status: "succeeded", metadata: {} });
    await expect(settlePlatformFeeForEvent(event(), { studioId: us.studioId, stripeAccountId: payment.stripe_account_id, livemode: false }, await loaded())).rejects.toThrow(/not_ready/);
    expect(s.returns).toEqual([]);
    s.returns.push({ id: "fr_stripe", amount: 10, created: 1766499999, metadata: {} });
    expect(await settlePlatformFeeForEvent(event(), { studioId: us.studioId, stripeAccountId: payment.stripe_account_id, livemode: false }, await loaded())).toBe("settled");
    expect(await row()).toMatchObject({ returned: 10 });
  });

  it("Dashboard refunds, delivered twice at once and again later, return each part once and end at the whole fee", async () => {
    const ctx = { studioId: us.studioId, stripeAccountId: payment.stripe_account_id, livemode: false };
    s.refunds.unshift({ id: "re_1", amount: 9000, created: 2, status: "succeeded", metadata: {} });
    expect(await Promise.all([settlePlatformFeeForEvent(event(), ctx, await loaded()), settlePlatformFeeForEvent(event(), ctx, await loaded())])).toEqual(["settled", "settled"]);
    expect(await row()).toMatchObject({ returned: 55, checked: true });
    s.refunds.unshift({ id: "re_2", amount: payment.amount_cents - 11000, created: 3, status: "succeeded", metadata: {} });
    for (let i = 0; i < 2; i++) expect(await settlePlatformFeeForEvent(event(), ctx, await loaded())).toBe("settled");
    expect(await row()).toMatchObject({ returned: 113 });
    expect(s.returns.map((r) => r.amount)).toEqual([10, 45, 58]);
  });

  it("the owner can read the fee of a payment; another member of the studio cannot", async () => {
    const member = await seedMember({ studioId: us.studioId, userId: us.practitionerUserId, practitionerId: us.practitionerId, clientId: us.clientId }, "fee-member");
    const read = (sub: string) => rest({ role: "authenticated", aud: "authenticated", sub }).from("payment_charge_attempts").select("platform_fee_cents, platform_fee_refunded_cents").eq("id", payment.id);
    expect((await read(us.practitionerUserId)).data).toEqual([{ platform_fee_cents: 113, platform_fee_refunded_cents: 113 }]);
    expect((await read(member.userId)).data).toEqual([]);
  });

  it("Canada: no fee before it is switched on, not even when prepared and accepted; then the same fee in CAD", async () => {
    const attempt = async (sc: PaymentScenario) => (await adminQuery(`select id from public.payment_charge_attempts where studio_id=$1`, [sc.studioId])).rows[0].id as string;
    for (const sc of [ca, caOn]) {
      expect(await setFee(sc, false)).toBe("ok");
      expect(await accept(sc)).toBe("ok");
      expect(await readPlatformFeeStatus(sc.studioId)).toMatchObject({ kind: "accepted", currency: "cad", required: true, enabled: false });
    }
    expect(await claim(ca, await attempt(ca))).toMatchObject({ result: "claimed", platform_fee_cents: null });
    expect(await setFee(caOn, true)).toBe("ok");
    expect(await claim(caOn, await attempt(caOn))).toMatchObject({ result: "claimed", platform_fee_cents: 113 });
  });

  it("a lost dispute whose event never came: the daily check returns the whole fee once and records for which dispute", async () => {
    const id = (await adminQuery(`select id from public.payment_charge_attempts where studio_id=$1`, [caOn.studioId])).rows[0].id as string;
    await adminQuery(`update public.payment_charge_attempts a set status='succeeded', stripe_payment_intent_id='pi_lost_' || id, stripe_charge_id='ch_lost_' || id, charged_at=now(), stripe_livemode=false,
      stripe_account_id=(select p.stripe_account_id from public.studio_payment_settings p where p.studio_id = a.studio_id) where id=$1`, [id]);
    Object.assign(s, { feeId: "fee_lost", currency: "cad", refunds: [], returns: [], keys: new Map(), disputes: [{ id: "dp_db", charge: `ch_lost_${id}`, amount: 22500, currency: "cad", status: "needs_response", created: 1 }] });
    const fee = async () => (await adminQuery(`select platform_fee_refunded_cents returned, platform_fee_returns -> 0 ->> 'dispute' dispute from public.payment_charge_attempts where id=$1`, [id])).rows[0];
    expect(await checkLostDisputes()).toMatchObject({ checked: 0, failed: 0 });
    s.disputes[0].status = "lost";
    expect(await checkLostDisputes()).toMatchObject({ checked: 1, settled: 1, failed: 0 });
    expect(await checkLostDisputes()).toMatchObject({ checked: 0, failed: 0 });
    expect([await fee(), s.returns.length]).toEqual([{ returned: 113, dispute: "dp_db" }, 1]);
  });

  it("the exemption hides the fee from the owner; the operator's page reads it back", async () => {
    const { loadStudioPlatformFee } = await import("@/lib/admin/platform-fee");
    const set = async (exempt: boolean) => (await admin().rpc("set_studio_platform_fee_exemption", { p_studio_id: ca.studioId, p_exempt: exempt, p_actor: "operator@example.test", p_reason: "agreement-7" })).data;
    expect(await loadStudioPlatformFee(admin() as never, ca.studioId)).toMatchObject({ state: "ok", exemption: null, history: [], fee: { kind: "waiting", bps: 50 }, totals: [] });
    expect(await set(true)).toBe("ok");
    expect(await readPlatformFeeStatus(ca.studioId)).toEqual({ kind: "hidden" });
    expect(await loadStudioPlatformFee(admin() as never, ca.studioId)).toMatchObject({ state: "ok", exemption: { reason: "agreement-7", actor: "operator@example.test" }, fee: { kind: "not_set_up" } });
    expect(await set(false)).toBe("ok");
    // 0666: with the exemption over, a studio without a card payment accepts again by itself; its old acceptance does not count.
    expect(await readPlatformFeeStatus(ca.studioId)).toEqual({ kind: "needs_acceptance", currency: "cad", required: true, startsNow: true });
    expect(await loadStudioPlatformFee(admin() as never, ca.studioId)).toMatchObject({ state: "ok", exemption: null, history: [{ exempt: false }, { exempt: true }] });
  });
});
