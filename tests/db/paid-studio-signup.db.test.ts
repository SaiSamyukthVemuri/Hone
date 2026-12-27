import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, userQuery, verifyAuthUser } from "./helpers/harness";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import {
  acceptBillingInvoice,
  type PaidInvoiceCommand,
} from "@/lib/subscriptions/paid-signup";
import {
  ENV_ON,
  SOLO_PRICE,
  STUDIO_PRICE,
  subscription,
  untaxed,
} from "../lib/subscriptions/helpers/fake-billing-client";
import { drainPaidSignupAlert, renderPaidStudioAlert, type PaidSignupAlertStore } from "@/lib/subscriptions/paid-studio-alert";
import { deliverOwnerSignupAlerts, deliverStudioSignupAlert, signupAlertIdempotencyKey, sweepSignupAlerts, type SignupAlertDeps, type SignupAlertStore } from "@/lib/platform-alerts/signup-alert";

afterAll(closePool);
const applySql =
  "select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9) as result";

async function fixture(plan: "solo" | "studio" = "solo") {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery(
    "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
    [user, email],
  );
  await verifyAuthUser(user);
  const claim = async () =>
    (
      await adminQuery(
        "select public.claim_hone_signup($1,$2,'Test studio','Test owner','US') as a",
        [user, plan],
      )
    ).rows[0].a;
  const [a, b] = await Promise.all([claim(), claim()]);
  expect(a.id).toBe(b.id);
  const amount = plan === "solo" ? 4900 : 9900;
  const price = plan === "solo" ? SOLO_PRICE : STUDIO_PRICE;
  const sub = subscription(
    {
      id: "sub_" + user,
      customer: "cus_" + user,
      metadata: { hone_attempt_id: a.id, hone_user_id: user, hone_plan: plan },
    },
    { id: price, unit_amount: amount },
  );
  const invoice: Awaited<
    ReturnType<ReturnType<typeof createBillingStripeClient>["readInvoice"]>
  > = {
    id: "in_" + user,
    subscription: sub.id,
    customer: sub.customer,
    reason: "subscription_create",
    status: "paid",
    currency: "usd",
    ...untaxed(amount),
    live: false,
    price,
    created: 1_800_000_000,
    periodStart: 1_800_000_000,
    finalizationError: null,
  };
  const signer = new Stripe("sk_test_fixture");
  const secret = "whsec_local_fixture";
  const client = createBillingStripeClient({
    HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_fixture",
    HONE_BILLING_WEBHOOK_SECRET: secret,
  });
  const adapter = {
    constructEvent: client.constructEvent,
    readInvoice: async () => invoice,
    retrieveSubscription: async () => sub,
  };
  async function receive(
    eventId: string,
    type = "invoice.paid",
    at = Math.floor(Date.now() / 1000),
    account?: string,
  ) {
    const raw = JSON.stringify({
      id: eventId,
      type,
      account,
      created: at,
      livemode: false,
      data: {
        object: {
          id: invoice.id,
          parent: { subscription_details: { subscription: sub.id } },
        },
      },
    });
    const sig = signer.webhooks.generateTestHeaderString({
      payload: raw,
      secret,
    });
    return acceptBillingInvoice(
      raw,
      sig,
      adapter,
      ENV_ON,
      async (c: PaidInvoiceCommand) =>
        (
          await adminQuery(c.p_restart ? "select public.apply_hone_restart_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result" : applySql, [
            c.p_event,
            c.p_attempt,
            c.p_user,
            c.p_plan,
            c.p_customer,
            c.p_subscription,
            c.p_invoice,
            c.p_kind,
            c.p_event_at,
            ...(c.p_restart ? [c.p_restart] : []),
          ])
        ).rows[0].result,
    );
  }
  const memberships = async () =>
    (
      await adminQuery(
        "select studio_id,id,role from public.practitioners where user_id=$1",
        [user],
      )
    ).rows;
  return { user, email, invoice, receive, memberships, sub };
}

describe("sandbox paid signup", () => {
  it.each(["solo", "studio"] as const)(
    "one %s owner and studio after concurrent signed deliveries",
    async (plan) => {
      const f = await fixture(plan);
      expect(await f.memberships()).toHaveLength(0);
      const id = "evt_" + randomUUID();
      expect(
        await Promise.all([
          f.receive(id),
          f.receive(id),
          f.receive("evt_" + randomUUID()),
        ]),
      ).toEqual([200, 200, 200]);
      const members = await f.memberships();
      expect(members).toHaveLength(1);
      expect(members[0].role).toBe("owner");
      expect((await adminQuery("select onboarding_v2_enabled from public.studios where id=$1",[members[0].studio_id])).rows[0].onboarding_v2_enabled).toBe(true);
      expect(
        (
          await userQuery(
            f.user,
            "select public.my_hone_billing_status($1) as value",
            [members[0].studio_id],
          )
        ).rows[0].value.plan,
      ).toBe(plan);
      expect(
        (
          await userQuery(
            randomUUID(),
            "select public.my_hone_billing_status($1) as value",
            [members[0].studio_id],
          )
        ).rows[0].value,
      ).toBeNull();
    },
  );

  it("hands the checkout generation to exactly one of several overlapping claims, and none once a session is bound", async () => {
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    await verifyAuthUser(user);
    const attempt = (await adminQuery("select public.claim_hone_signup($1,'studio','Test studio','Test owner','US') as a", [user])).rows[0].a;
    // Only the service worker may call it: revoked by name from public, anon, authenticated and service_role, then granted to service_role alone.
    const priv = (await adminQuery(
      "select r, has_function_privilege(r, 'public.claim_hone_checkout_generation(uuid,uuid)', 'execute') as ok from unnest(array['anon','authenticated','service_role']) r",
    )).rows as { r: string; ok: boolean }[];
    expect(Object.fromEntries(priv.map((x) => [x.r, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
    expect((await adminQuery("select has_function_privilege('public','public.claim_hone_checkout_generation(uuid,uuid)','execute') as ok")).rows[0].ok).toBe(false);
    const claim = async () => (await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [attempt.id, user])).rows[0].g as number | null;
    const got = await Promise.all([claim(), claim(), claim(), claim()]);
    expect(got.filter((g) => g !== null)).toEqual([1]);
    // A stranger, or a claim while the first is live, gets nothing.
    expect((await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [attempt.id, randomUUID()])).rows[0].g).toBeNull();
    expect(await claim()).toBeNull();
    // A crashed claim lapses: after the lease the next one gets generation 2, never a repeat of 1.
    await adminQuery("update public.hone_signup_attempts set checkout_claimed_at = now() - interval '3 minutes' where id=$1", [attempt.id]);
    expect(await claim()).toBe(2);
    // Once a session is bound there is nothing left to claim.
    await adminQuery("select public.bind_hone_checkout($1,$2,$3,'https://checkout.example.test/x')", [attempt.id, user, "cs_test_" + randomUUID()]);
    await adminQuery("update public.hone_signup_attempts set checkout_claimed_at = now() - interval '3 minutes' where id=$1", [attempt.id]);
    expect(await claim()).toBeNull();
  });

  it("hands the lease back only to the request that holds it, so an immediate retry claims the next generation (0407)", async () => {
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    await verifyAuthUser(user);
    const attempt = (await adminQuery("select public.claim_hone_signup($1,'studio','Test studio','Test owner','US') as a", [user])).rows[0].a;
    const sig = "public.release_hone_checkout_generation(uuid,uuid,integer)";
    const priv = (await adminQuery(
      `select r, has_function_privilege(r, '${sig}', 'execute') as ok from unnest(array['anon','authenticated','service_role']) r`,
    )).rows as { r: string; ok: boolean }[];
    expect(Object.fromEntries(priv.map((x) => [x.r, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
    expect((await adminQuery(`select has_function_privilege('public','${sig}','execute') as ok`)).rows[0].ok).toBe(false);
    const claim = async () => (await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [attempt.id, user])).rows[0].g as number | null;
    const release = async (u: string, g: number) => (await adminQuery("select public.release_hone_checkout_generation($1,$2,$3) as r", [attempt.id, u, g])).rows[0].r as boolean;
    expect(await claim()).toBe(1);
    expect(await claim()).toBeNull(); // the failed request still holds the lease
    expect(await release(randomUUID(), 1)).toBe(false); // a stranger cannot release it
    expect(await release(user, 2)).toBe(false); // nor can a request that does not hold this generation
    expect(await claim()).toBeNull();
    expect(await release(user, 1)).toBe(true);
    expect(await release(user, 1)).toBe(false); // already released: nothing to clear
    expect(await claim()).toBe(2); // the retry claims at once, and the generation never repeats
    // A late release of generation 1 cannot clear generation 2's lease.
    expect(await release(user, 1)).toBe(false);
    expect(await claim()).toBeNull();
    // Nothing to release once a session is bound.
    await adminQuery("select public.bind_hone_checkout($1,$2,$3,'https://checkout.example.test/x')", [attempt.id, user, "cs_test_" + randomUUID()]);
    expect(await release(user, 2)).toBe(false);
  });

  // Codex P2 (0387 expire_hone_checkout): a request claims a generation just before the attempt turns 31 minutes old; a concurrent
  // submission just after the boundary finds no session yet and asks to expire the attempt. That expiry must be refused while the
  // lease is live, so the first request can still bind its new session; once the lease lapses or is released, expiry proceeds.
  it("refuses to expire an attempt while a checkout generation is leased, and expires it once the lease is gone", async () => {
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    await verifyAuthUser(user);
    const attempt = (await adminQuery("select public.claim_hone_signup($1,'studio','Test studio','Test owner','US') as a", [user])).rows[0].a;
    await adminQuery("update public.hone_signup_attempts set created_at = now() - interval '31 minutes' where id=$1", [attempt.id]);
    const claim = async () => (await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [attempt.id, user])).rows[0].g as number | null;
    const expire = async () => (await adminQuery("select public.expire_hone_checkout($1,$2,null) as e", [attempt.id, user])).rows[0].e as boolean;
    const state = async () => (await adminQuery("select state from public.hone_signup_attempts where id=$1", [attempt.id])).rows[0].state as string;
    expect(await claim()).toBe(1);
    expect(await expire()).toBe(false); // refused: generation 1 is leased and creating a session
    expect(await state()).toBe("open");
    const session = "cs_test_" + randomUUID();
    expect((await adminQuery("select public.bind_hone_checkout($1,$2,$3,'https://checkout.example.test/x') as b", [attempt.id, user, session])).rows[0].b).toBe(true);
    // A released lease no longer blocks expiry (a fresh attempt, since this one is bound).
    const user2 = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user2, user2 + "@example.test"]);
    await verifyAuthUser(user2);
    const a2 = (await adminQuery("select public.claim_hone_signup($1,'solo','Test studio','Test owner','US') as a", [user2])).rows[0].a;
    expect((await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [a2.id, user2])).rows[0].g).toBe(1);
    expect((await adminQuery("select public.expire_hone_checkout($1,$2,null) as e", [a2.id, user2])).rows[0].e).toBe(false);
    expect((await adminQuery("select public.release_hone_checkout_generation($1,$2,1) as r", [a2.id, user2])).rows[0].r).toBe(true);
    expect((await adminQuery("select public.expire_hone_checkout($1,$2,null) as e", [a2.id, user2])).rows[0].e).toBe(true);
    // A lapsed lease (crashed request) no longer blocks expiry either.
    const user3 = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user3, user3 + "@example.test"]);
    await verifyAuthUser(user3);
    const a3 = (await adminQuery("select public.claim_hone_signup($1,'solo','Test studio','Test owner','US') as a", [user3])).rows[0].a;
    expect((await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [a3.id, user3])).rows[0].g).toBe(1);
    await adminQuery("update public.hone_signup_attempts set checkout_claimed_at = now() - interval '3 minutes' where id=$1", [a3.id]);
    expect((await adminQuery("select public.expire_hone_checkout($1,$2,null) as e", [a3.id, user3])).rows[0].e).toBe(true);
    // A bound session that Stripe reports expired still expires the attempt, even within two minutes of its claim.
    expect((await adminQuery("select public.expire_hone_checkout($1,$2,$3) as e", [attempt.id, user, session])).rows[0].e).toBe(true);
    expect(await state()).toBe("expired");
  });

  // HON-70 lease invariant (the expired-branch twin of Codex P2 checkout-action.ts:105): past 31 minutes the action claims the lease,
  // looks the attempt up at Stripe while holding it, and expires under that SAME lease, so no request can create a session between
  // its lookup and the expiry. The expiry is allowed only for the caller's own, current generation; any other lease still blocks it.
  it("expires an unbound attempt under the caller's own lease, and under no one else's", async () => {
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    await verifyAuthUser(user);
    const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Test studio','Test owner','US') as a", [user])).rows[0].a;
    await adminQuery("update public.hone_signup_attempts set created_at = now() - interval '32 minutes' where id=$1", [attempt.id]);
    const sig = "public.expire_hone_checkout(uuid,uuid,text,integer)";
    const priv = (await adminQuery(
      `select r, has_function_privilege(r, '${sig}', 'execute') as ok from unnest(array['anon','authenticated','service_role']) r`,
    )).rows as { r: string; ok: boolean }[];
    expect(Object.fromEntries(priv.map((x) => [x.r, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
    expect((await adminQuery(`select has_function_privilege('public','${sig}','execute') as ok`)).rows[0].ok).toBe(false);
    expect((await adminQuery("select count(*)::int as n from pg_proc where proname='expire_hone_checkout'")).rows[0].n).toBe(1);
    const claim = async () => (await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [attempt.id, user])).rows[0].g as number | null;
    const expire = async (g: number | null) => (await adminQuery("select public.expire_hone_checkout($1,$2,null,$3) as e", [attempt.id, user, g])).rows[0].e as boolean;
    const row = async () => (await adminQuery("select state, checkout_claimed_at from public.hone_signup_attempts where id=$1", [attempt.id])).rows[0];
    expect(await claim()).toBe(1);
    expect(await claim()).toBeNull(); // generation 1's holder is the only one who can act now
    expect(await expire(null)).toBe(false); // a caller holding no lease is refused, as before
    expect(await expire(2)).toBe(false); // a generation that was never claimed is not this lease
    expect((await row()).state).toBe("open");
    expect(await expire(1)).toBe(true); // the holder, whose lookup was made under this lease, expires the attempt
    const after = await row();
    expect(after.state).toBe("expired");
    expect(after.checkout_claimed_at).toBeNull();
    expect(await claim()).toBeNull(); // and no generation, so no session, can follow an expiry
    // A stale generation cannot expire under a newer holder's lease.
    const user2 = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user2, user2 + "@example.test"]);
    await verifyAuthUser(user2);
    const a2 = (await adminQuery("select public.claim_hone_signup($1,'solo','Test studio','Test owner','US') as a", [user2])).rows[0].a;
    const g = async () => (await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [a2.id, user2])).rows[0].g as number | null;
    expect(await g()).toBe(1);
    expect((await adminQuery("select public.release_hone_checkout_generation($1,$2,1) as r", [a2.id, user2])).rows[0].r).toBe(true);
    expect(await g()).toBe(2);
    expect((await adminQuery("select public.expire_hone_checkout($1,$2,null,1) as e", [a2.id, user2])).rows[0].e).toBe(false);
    expect((await adminQuery("select state from public.hone_signup_attempts where id=$1", [a2.id])).rows[0].state).toBe("open");
  });

  it("never provisions a second studio or owner for a second COMPLETED Checkout of the same attempt", async () => {
    const f = await fixture("studio");
    expect(await f.receive("evt_" + randomUUID())).toBe(200);
    const [first] = await f.memberships();
    const attempt = (await adminQuery("select id,customer_id,subscription_id from public.hone_signup_attempts where user_id=$1", [f.user])).rows[0];
    // A second hosted Checkout the same person completed: a different customer, subscription and invoice.
    const again = randomUUID();
    const second = await adminQuery(applySql, [
      "evt_" + again, attempt.id, f.user, "studio", "cus_" + again, "sub_" + again, "in_" + again, "initial_paid", new Date().toISOString(),
    ]);
    expect(second.rows[0].result).not.toBe("provisioned");
    // And a concurrent pair of them, as two tabs or a redelivery storm would send.
    await Promise.all([1, 2].map(() => {
      const n = randomUUID();
      return adminQuery(applySql, ["evt_" + n, attempt.id, f.user, "studio", "cus_" + n, "sub_" + n, "in_" + n, "initial_paid", new Date().toISOString()]).catch(() => null);
    }));
    const members = await f.memberships();
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ studio_id: first.studio_id, role: "owner" });
    expect((await adminQuery("select count(*)::int as n from public.studios where id in (select studio_id from public.practitioners where user_id=$1)", [f.user])).rows[0].n).toBe(1);
    expect((await adminQuery("select count(*)::int as n from public.hone_signup_attempts where user_id=$1", [f.user])).rows[0].n).toBe(1);
    // The original purchase is untouched.
    const after = (await adminQuery("select customer_id,subscription_id,studio_id from public.hone_signup_attempts where id=$1", [attempt.id])).rows[0];
    expect(after.customer_id).toBe(attempt.customer_id);
    expect(after.subscription_id).toBe(attempt.subscription_id);
  });

  it("restores the original studio only after collection and ignores old cancellation events", async () => {
    const f = await fixture("studio");
    const event = () => "evt_" + randomUUID();
    await f.receive(event());
    const [owner] = await f.memberships();
    const attempt = f.sub.metadata.hone_attempt_id;
    const original = f.sub.id;
    async function claim(user = f.user) {
      return (await adminQuery("select public.claim_hone_restart($1,$2) as r",[owner.studio_id,user])).rows[0].r;
    }
    const cancel = () => adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4) as ok",[original,f.sub.customer,attempt,f.user]);
    const status = async () => (await userQuery(f.user,"select public.my_hone_billing_status($1) as b",[owner.studio_id])).rows[0].b.status;
    expect(await claim()).toBeNull();
    await cancel();
    expect(await claim(randomUUID())).toBeNull();
    const [a,b] = await Promise.all([claim(),claim()]);
    expect(a.id).toBe(b.id);
    f.sub.id = f.invoice.subscription = "sub_new_" + randomUUID();
    f.invoice.id = "in_new_" + randomUUID();
    f.sub.metadata.hone_restart_id = randomUUID();
    await f.receive(event());
    expect(await status()).toBe("canceled");
    f.sub.metadata.hone_restart_id = a.id;
    f.invoice.collected=0;
    await f.receive(event());
    expect(await status()).toBe("canceled");
    f.invoice.collected=f.invoice.total;
    await Promise.all([f.receive(event()),f.receive(event())]);
    expect((await cancel()).rows[0].ok).toBe(false);
    expect(await status()).toBe("active");
    expect(await f.memberships()).toEqual([owner]);
    expect((await adminQuery("select count(*) as n from public.hone_subscription_notices where invoice_id=$1 and kind='receipt'",[f.invoice.id])).rows[0].n).toBe("1");
  });

  // Codex P2 (settings/subscription/actions.ts:134): a restart intent that never reached Stripe is replaced once it is two minutes
  // old, so the retry gets a fresh claim time (Stripe needs an expiry 30+ minutes away). Never sooner, and only the current intent.
  it("replaces a restart intent only after two minutes, once, and only when the server names the current intent", async () => {
    const f = await fixture("studio");
    await f.receive("evt_" + randomUUID());
    const [owner] = await f.memberships();
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [f.sub.id, f.sub.customer, f.sub.metadata.hone_attempt_id, f.user]);
    const claim = async (expired: string | null = null) =>
      (await adminQuery("select public.claim_hone_restart($1,$2,$3) as r", [owner.studio_id, f.user, expired])).rows[0].r as { id: string; created: number };
    const age = (seconds: number) => adminQuery("update public.hone_signup_attempts set restart_started_at = now() - make_interval(secs => $2) where id=$1", [f.sub.metadata.hone_attempt_id, seconds]);
    const first = await claim();
    await age(90);
    expect((await claim(first.id)).id).toBe(first.id); // under two minutes: a create may still be in flight
    await age(121);
    const [x, y] = await Promise.all([claim(first.id), claim(first.id)]);
    expect(x.id).not.toBe(first.id);
    expect(y.id).toBe(x.id); // two overlapping retries replace it once
    expect(Math.abs(x.created - Date.now() / 1000)).toBeLessThan(30);
    await age(600);
    expect((await claim(first.id)).id).toBe(x.id); // a stale intent id never replaces the current one
  });

  // HON-84 + HON-70 (5 Dec): ONE signup email per new studio, across both paths (0413). A paid studio owes it from the moment it is
  // provisioned; Stripe replays, concurrent drains, the worker and a later owner sign-in send zero more. Fake transport only.
  it("one paid studio gives exactly ONE signup email to the signup address, through every replay and both paths", async () => {
    const f = await fixture("studio");
    const event = "evt_" + randomUUID();
    expect(await f.receive(event)).toBe(200);
    const [owner] = await f.memberships();
    const attempt = f.sub.metadata.hone_attempt_id;
    // Provisioning owes the one email (0413's trigger, same transaction) and starts the paid path's retry state (0389).
    const record = async () => (await adminQuery("select status, delivery_key from public.studio_signup_alerts where studio_id=$1", [owner.studio_id])).rows;
    expect(await record()).toEqual([{ status: "pending", delivery_key: expect.any(String) }]);
    const due = async () => (await adminQuery("select signup_alert_due_at from public.hone_signup_attempts where id=$1", [attempt])).rows[0].signup_alert_due_at;
    expect(await due()).not.toBeNull();

    // Only the service worker may touch the paid path's commands.
    for (const sig of ["public.claim_hone_paid_signup_alert(uuid)", "public.finish_hone_paid_signup_alert(uuid,boolean)"]) {
      const priv = (await adminQuery(
        `select r, has_function_privilege(r, '${sig}', 'execute') as ok from unnest(array['anon','authenticated','service_role']) r`,
      )).rows as { r: string; ok: boolean }[];
      expect(Object.fromEntries(priv.map((x) => [x.r, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
      expect((await adminQuery(`select has_function_privilege('public','${sig}','execute') as ok`)).rows[0].ok).toBe(false);
    }

    const paidStore: PaidSignupAlertStore = {
      async claim(p) { return (await adminQuery("select public.claim_hone_paid_signup_alert($1) as c", [p])).rows[0].c; },
      async finish(a, settled) { await adminQuery("select public.finish_hone_paid_signup_alert($1,$2)", [a, settled]); },
    };
    const toClaim = (x: { studio_id: string; attempt_id: string; delivery_key: string }) => ({ studioId: x.studio_id, attemptId: x.attempt_id, deliveryKey: x.delivery_key });
    const signupStore: SignupAlertStore = {
      async claimForOwner(user) { return (await adminQuery("select * from public.claim_owner_signup_alerts($1)", [user])).rows.map(toClaim); },
      async claimForStudio(studio) { const r = (await adminQuery("select * from public.claim_studio_signup_alert($1)", [studio])).rows[0]; return r ? toClaim(r) : null; },
      // Scoped to this test's studio: other files in a parallel run sweep their own (the #1955 cross-file race).
      async claimDue(limit) { return (await adminQuery("select * from public.claim_due_signup_alerts($1, $2::uuid[])", [limit, [owner.studio_id]])).rows.map(toClaim); },
      async finish(c, result) { await adminQuery("select public.record_studio_signup_alert_result($1,$2,$3)", [c.studioId, c.attemptId, result]); },
    };
    const sends: { to: string[]; subject: string; text: string; key?: string }[] = [];
    let accept = false;
    const transport = { emails: { send: async (p: { to: string[]; subject: string; text: string }, o?: { idempotencyKey?: string }) => {
      if (!accept) return { data: null, error: { name: "rate_limit_exceeded" } };
      sends.push({ to: p.to, subject: p.subject, text: p.text, key: o?.idempotencyKey });
      return { data: { id: "msg_fake" }, error: null };
    } } };
    const deps = (env: Record<string, string>): SignupAlertDeps => ({ store: signupStore, transport, env, from: "Hone <hello@hone.test>",
      retry: { maxAttempts: 1, backoffMs: [0], budgetMs: 2_000, minAttemptMs: 1 } });
    const configured = deps({ SIGNUP_ALERT_RECIPIENTS: "signups@hone.test" });
    // Scoped to this attempt: other tests in this file leave their own paid studios owed.
    const drain = (env: SignupAlertDeps) =>
      drainPaidSignupAlert(attempt, { store: paidStore, send: (studio, render) => deliverStudioSignupAlert(studio, env, render), origin: "https://console.hone.test" });
    const ready = () => adminQuery("update public.hone_signup_attempts set signup_alert_due_at=now() where id=$1 and signup_alert_due_at is not null", [attempt]);

    // The signup list is not configured: nothing is claimed or sent, and the email stays owed on both records.
    expect(await drain(deps({}))).toBe("retry");
    expect((await record())[0].status).toBe("pending");
    expect(await due()).not.toBeNull();
    // The provider refuses in a way that may pass: still owed.
    await ready();
    expect(await drain(configured)).toBe("retry");
    expect((await record())[0].status).toBe("pending");
    // Accepted: ONE email, then settled everywhere. Three concurrent drains (webhook replays, the worker) still send one.
    accept = true;
    await ready();
    const results = await Promise.all([drain(configured), drain(configured), drain(configured)]);
    expect(results.filter((r) => r === "settled")).toHaveLength(1);
    expect(sends).toHaveLength(1);
    expect(sends[0].to).toEqual(["signups@hone.test"]);
    expect(sends[0].key).toBe(signupAlertIdempotencyKey((await record())[0].delivery_key));
    expect(sends[0].subject).toMatch(/^Paid Hone studio created \(Studio, /);
    expect(sends[0].text).toContain("https://console.hone.test/admin/studios");
    expect(sends[0].subject + sends[0].text).not.toContain(owner.studio_id);
    expect((await record())[0].status).toBe("sent");
    expect(await due()).toBeNull();

    // Stripe replays (the same event, a new event, a concurrent pair), each followed by the webhook's drain: zero more.
    for (const e of [event, "evt_" + randomUUID()]) {
      expect(await f.receive(e)).toBe(200);
      expect(await drain(configured)).toBe("none");
    }
    expect(await Promise.all([f.receive(event), f.receive("evt_" + randomUUID())])).toEqual([200, 200]);
    // Even if the paid path's retry state were due again, 0413 claims nothing more: settled, nothing sent.
    await adminQuery("update public.hone_signup_attempts set signup_alert_due_at=now() where id=$1", [attempt]);
    expect(await drain(configured)).toBe("settled");
    // The owner's later sign-ins (the activation path) claim nothing either.
    expect(await deliverOwnerSignupAlerts(f.user, configured)).toEqual({ claimed: 0, sent: 0 });
    expect(await deliverOwnerSignupAlerts(f.user, configured)).toEqual({ claimed: 0, sent: 0 });
    expect(await f.memberships()).toEqual([owner]);
    expect(sends).toHaveLength(1);
  });

  // HON-84 + HON-70: when 0413's daily sweep (or the activation path) wins the claim, a paid signup's studio is still announced
  // with the paid wording, and an invited owner's studio with the activation wording. Still one email per studio.
  it("whichever path wins, a paid studio's one email has the paid wording and an invited owner's studio the activation wording", async () => {
    const f = await fixture("solo");
    expect(await f.receive("evt_" + randomUUID())).toBe(200);
    const [paidOwner] = await f.memberships();
    const paidStudio = paidOwner.studio_id as string;
    // An invited owner (Admin -> New studio, then sign-in): the owner membership becomes active.
    const invitedUser = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [invitedUser, invitedUser + "@example.test"]);
    await verifyAuthUser(invitedUser);
    const invitedStudio = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Invited studio',$1,$2) returning id",
      [invitedUser + "@example.test", "studio-" + randomUUID()])).rows[0].id as string;
    await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Owner',$3,'owner',true)",
      [invitedStudio, invitedUser, invitedUser + "@example.test"]);

    // The paid content is readable only by the service worker, and only for a paid signup's studio.
    const sig = "public.read_hone_paid_signup_content(uuid)";
    const priv = (await adminQuery(`select r, has_function_privilege(r, '${sig}', 'execute') as ok from unnest(array['anon','authenticated','service_role']) r`)).rows as { r: string; ok: boolean }[];
    expect(Object.fromEntries(priv.map((x) => [x.r, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
    const content = async (studio: string) => (await adminQuery("select public.read_hone_paid_signup_content($1) as c", [studio])).rows[0].c;
    expect(await content(paidStudio)).toMatchObject({ plan: "solo" });
    expect(await content(invitedStudio)).toBeNull();

    const ORIGIN = "https://hone.care";
    const toClaim = (x: { studio_id: string; attempt_id: string; delivery_key: string }) => ({ studioId: x.studio_id, attemptId: x.attempt_id, deliveryKey: x.delivery_key });
    const claimOne = async (studio: string) => (await adminQuery("select * from public.claim_studio_signup_alert($1)", [studio])).rows.map(toClaim);
    const store: SignupAlertStore = {
      async claimForOwner(user) { return (await adminQuery("select * from public.claim_owner_signup_alerts($1)", [user])).rows.map(toClaim); },
      async claimForStudio(studio) { return (await claimOne(studio))[0] ?? null; },
      // The real daily-sweep command, scoped to this test's two studios (other files in a parallel run sweep their own).
      async claimDue(limit) {
        return (await adminQuery("select * from public.claim_due_signup_alerts($1, $2::uuid[])", [limit, [paidStudio, invitedStudio]])).rows.map(toClaim);
      },
      async finish(c, result) { await adminQuery("select public.record_studio_signup_alert_result($1,$2,$3)", [c.studioId, c.attemptId, result]); },
    };
    const sends: { key?: string; subject: string; text: string }[] = [];
    const deps: SignupAlertDeps = {
      store,
      transport: { emails: { send: async (p, o) => { sends.push({ key: o?.idempotencyKey, subject: p.subject, text: p.text }); return { data: { id: "msg" }, error: null }; } } },
      env: { SIGNUP_ALERT_RECIPIENTS: "signups@hone.test", NEXT_PUBLIC_APP_ORIGIN: ORIGIN },
      from: "Hone <hello@hone.test>",
      retry: { maxAttempts: 1, backoffMs: [0], budgetMs: 2_000, minAttemptMs: 1 },
      contentFor: async (studio) => { const c = await content(studio); return c ? renderPaidStudioAlert(c, ORIGIN) : null; },
    };
    // The sweep wins both studios.
    expect(await sweepSignupAlerts(deps, 10)).toEqual({ claimed: 2, sent: 2 });
    const keyOf = async (studio: string) =>
      signupAlertIdempotencyKey((await adminQuery("select delivery_key from public.studio_signup_alerts where studio_id=$1", [studio])).rows[0].delivery_key);
    expect(sends.every((m) => m.key !== undefined)).toBe(true);
    const paidKey = await keyOf(paidStudio);
    const invitedKey = await keyOf(invitedStudio);
    expect(sends.find((m) => m.key === paidKey)?.subject).toMatch(/^Paid Hone studio created \(Solo, /);
    expect(sends.find((m) => m.key === paidKey)?.text).toMatch(/^Paid studio created/);
    expect(sends.find((m) => m.key === invitedKey)?.subject).toBe("[Hone] New studio owner activated");
    // The paid path and the activation path then find nothing more to send: still one email per studio.
    const attempt = f.sub.metadata.hone_attempt_id;
    const paidStore: PaidSignupAlertStore = {
      async claim(a) { return (await adminQuery("select public.claim_hone_paid_signup_alert($1) as c", [a])).rows[0].c; },
      async finish(a, settled) { await adminQuery("select public.finish_hone_paid_signup_alert($1,$2)", [a, settled]); },
    };
    expect(await drainPaidSignupAlert(attempt, { store: paidStore, send: (studio, render) => deliverStudioSignupAlert(studio, deps, render), origin: ORIGIN })).toBe("settled");
    expect(await deliverOwnerSignupAlerts(invitedUser, deps)).toEqual({ claimed: 0, sent: 0 });
    expect(await deliverOwnerSignupAlerts(f.user, deps)).toEqual({ claimed: 0, sent: 0 });
    expect(sends).toHaveLength(2);
  });

  it("Stripe redelivering the SAME collected-invoice event, now and later, leaves one studio, one owner and one event row", async () => {
    const f = await fixture("studio");
    const event = "evt_" + randomUUID();
    expect(await f.receive(event)).toBe(200);
    const [first] = await f.memberships();
    // Redelivered straight away, again after a different later event, and as a concurrent pair: always acknowledged, never a second studio.
    expect(await f.receive(event)).toBe(200);
    expect(await f.receive("evt_" + randomUUID())).toBe(200);
    expect(await Promise.all([f.receive(event), f.receive(event)])).toEqual([200, 200]);
    const members = await f.memberships();
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ studio_id: first.studio_id, id: first.id, role: "owner" });
    expect((await adminQuery("select count(*)::int as n from public.hone_billing_events where id=$1", [event])).rows[0].n).toBe(1);
    expect((await adminQuery("select count(*)::int as n from public.studios where id=$1", [first.studio_id])).rows[0].n).toBe(1);
    expect((await adminQuery("select count(*)::int as n from public.hone_signup_attempts where user_id=$1", [f.user])).rows[0].n).toBe(1);
  });

  it("recovers from a provisioning failure by replaying the same signed event", async () => {
    const f = await fixture();
    const event = "evt_" + randomUUID();
    await adminQuery(
      "update auth.users set email_confirmed_at=null where id=$1",
      [f.user],
    );
    await expect(f.receive(event)).rejects.toThrow();
    expect(await f.memberships()).toHaveLength(0);
    expect(
      (
        await adminQuery(
          "select id from public.hone_billing_events where id=$1",
          [event],
        )
      ).rows,
    ).toHaveLength(0);
    await adminQuery(
      "update auth.users set email_confirmed_at=now() where id=$1",
      [f.user],
    );
    expect(await f.receive(event)).toBe(200);
    expect(await f.memberships()).toHaveLength(1);
  });

  it("ignores a signed delivery for a different Stripe account", async () => {
    const f = await fixture();
    expect(
      await f.receive(
        "evt_" + randomUUID(),
        "invoice.paid",
        undefined,
        "acct_other_fixture",
      ),
    ).toBe(200);
    expect(await f.memberships()).toHaveLength(0);
  });

  it("asks Stripe to redeliver an early renewal until the original purchase exists", async () => {
    const f = await fixture();
    const initial = f.invoice.id;
    const renewal = "in_" + randomUUID();
    const renewalEvent = "evt_" + randomUUID();
    f.invoice.id = renewal;
    f.invoice.reason = "subscription_cycle";
    expect(await f.receive(renewalEvent)).toBe(503);
    expect(await f.memberships()).toHaveLength(0);
    f.invoice.id = initial;
    f.invoice.reason = "subscription_create";
    expect(await f.receive("evt_" + randomUUID())).toBe(200);
    f.invoice.id = renewal;
    f.invoice.reason = "subscription_cycle";
    expect(await f.receive(renewalEvent)).toBe(200);
    expect(await f.memberships()).toHaveLength(1);
  });

  it("declined, manually marked paid and wrong-price first invoices grant nothing", async () => {
    const f = await fixture();
    f.invoice.status = "open";
    f.invoice.collected = 0;
    f.invoice.amountPaid = 0;
    await f.receive("evt_" + randomUUID(), "invoice.payment_failed");
    f.invoice.status = "paid";
    f.invoice.amountPaid = 4900;
    await f.receive("evt_" + randomUUID());
    f.invoice.collected = 4900;
    f.invoice.price = STUDIO_PRICE;
    await f.receive("evt_" + randomUUID());
    expect(await f.memberships()).toHaveLength(0);
  });

  it("grants seven days, keeps the first failure on retry, and recovers the original studio", async () => {
    const f = await fixture();
    await f.receive("evt_" + randomUUID());
    const [owner] = await f.memberships();
    const client = randomUUID();
    await adminQuery(
      "insert into public.clients(id,studio_id,name) values($1,$2,'Demo')",
      [client, owner.studio_id],
    );
    const chart = () =>
      adminQuery(
        "insert into public.sessions(studio_id,client_id,practitioner_id,modality) values($1,$2,$3,'electrolysis') returning id",
        [owner.studio_id, client, owner.id],
      );
    const book = () =>
      adminQuery(
        "insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes) values ($1,$2,$3,now()+interval '1 day',now()+interval '1 day 15 min',15)",
        [owner.studio_id, client, owner.id],
      );
    const status = async () =>
      (
        await userQuery(
          f.user,
          "select public.my_hone_billing_status($1) as s",
          [owner.studio_id],
        )
      ).rows[0].s;
    f.invoice.id = "in_" + randomUUID();
    f.invoice.reason = "subscription_cycle";
    f.invoice.status = "open";
    f.invoice.amountPaid = 0;
    f.invoice.collected = 0;
    f.sub.status = "past_due";
    const first = Math.floor(Date.now() / 1000) - 6 * 86400;
    await f.receive("evt_" + randomUUID(), "invoice.payment_failed", first);
    await f.receive(
      "evt_" + randomUUID(),
      "invoice.payment_failed",
      first + 3600,
    );
    expect(await status()).toMatchObject({
      status: "past_due", overdue: true,
    });
    expect(Date.parse((await status()).deadline)).toBe(
      (first + 7 * 86400) * 1000,
    );
    const sessionId = (await chart()).rows[0].id;
    // Deliver the earlier failure late. The clock crosses the deadline without any new job.
    await f.receive(
      "evt_" + randomUUID(),
      "invoice.payment_failed",
      first - 86400,
    );
    expect(await status()).toMatchObject({ status: "paused", overdue: true });
    await expect(chart()).rejects.toThrow(/subscription_payment_required/);
    await expect(book()).rejects.toThrow(/subscription_payment_required/);
    // Care already under way is never refused: the session existed before the lock, so its block,
    // electrolysis entry and laser entry are all accepted.
    await adminQuery("insert into public.session_blocks(studio_id,session_id) values ($1,$2)", [owner.studio_id, sessionId]);
    await adminQuery("insert into public.electrolysis_entries(session_id,area) values ($1,'chin')", [sessionId]);
    await adminQuery("insert into public.laser_entries(session_id,zone) values ($1,'chin')", [sessionId]);
    f.invoice.status = "paid";
    f.invoice.amountPaid = 4900;
    f.invoice.collected = 4900;
    f.sub.status = "active";
    await f.receive("evt_" + randomUUID());
    await f.receive("evt_" + randomUUID(), "invoice.payment_failed", first);
    expect(await status()).toMatchObject({ status: "active", deadline: null, overdue: false });
    await book();
    await chart();
    expect(await f.memberships()).toEqual([owner]);
  });

  it("offers the oldest unpaid invoice and advances to the next after settlement", async () => {
    const f = await fixture();
    await f.receive(randomUUID());
    const [owner] = await f.memberships();
    // The signed-in status says only THAT an invoice is overdue; which one is read by the server command.
    const snapshot = async () => {
      const s = (await userQuery(f.user, "select public.my_hone_billing_status($1) as s", [owner.studio_id])).rows[0].s;
      const ids = (await adminQuery("select public.read_hone_billing_provider_ids($1,$2) as ids", [owner.studio_id, f.user])).rows[0].ids;
      return { ...s, invoice: ids.invoice };
    };
    const earlier = "in_" + randomUUID();
    const later = "in_" + randomUUID();
    const now = Math.floor(Date.now() / 1000);
    f.invoice.reason = "subscription_cycle";
    f.invoice.status = "open";
    f.invoice.amountPaid = f.invoice.collected = 0;
    f.sub.status = "past_due";
    f.invoice.id = later;
    await f.receive(randomUUID(), "invoice.payment_failed", now - 60);
    f.invoice.id = earlier;
    await f.receive(randomUUID(), "invoice.payment_failed", now - 8 * 86400);
    expect(await snapshot()).toMatchObject({ status: "paused", invoice: earlier });
    f.invoice.status = "paid";
    f.invoice.amountPaid = f.invoice.collected = 4900;
    await f.receive(randomUUID());
    expect(await snapshot()).toMatchObject({ status: "past_due", invoice: later });
    f.invoice.id = later;
    await f.receive(randomUUID());
    expect(await snapshot()).toMatchObject({ status: "active", invoice: null });
  });

  it.each(["anon", "authenticated"] as const)(
    "rejects direct purchase commands for %s",
    async (role) => {
      await expect(
        asRole(role, (q) =>
          q("select public.claim_hone_signup($1,'solo','Studio','Owner','US')", [
            randomUUID(),
          ]),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, (q) => q("select * from public.hone_signup_attempts")),
      ).rejects.toThrow(/permission denied/);
    },
  );
});

describe("subscription notification outbox", () => {
  const claim = async (email: string) =>
    (
      await adminQuery(
        "select public.claim_hone_subscription_notice($1) as notice",
        [email],
      )
    ).rows[0].notice;
  type Claimed = {
    id: string;
    lease: string;
    kind: string;
    deadline: string | null;
    recipient: string;
  };
  const authorize = async (n: Claimed, digest = "a".repeat(64)) =>
    (
      await adminQuery(
        "select public.authorize_hone_subscription_notice($1,$2,$3,$4,$5) as ok",
        [n.id, n.lease, n.recipient, digest, n.deadline],
      )
    ).rows[0].ok;
  const finish = async (n: Claimed) =>
    (
      await adminQuery(
        "select public.finish_hone_subscription_notice($1,$2) as ok",
        [n.id, n.lease],
      )
    ).rows[0].ok;
  async function initial() {
    const f = await fixture();
    await Promise.all([f.receive(randomUUID()), f.receive(randomUUID())]);
    const receipts = (
      await Promise.all([claim(f.email), claim(f.email)])
    ).filter(Boolean);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].kind).toBe("receipt");
    expect(await authorize(receipts[0])).toBe(true);
    expect(await finish(receipts[0])).toBe(true);
    expect(await claim(f.email)).toBeNull();
    f.invoice.id = "in_" + randomUUID();
    f.invoice.reason = "subscription_cycle";
    f.invoice.status = "open";
    f.invoice.amountPaid = 0;
    f.invoice.collected = 0;
    f.sub.status = "past_due";
    return f;
  }
  async function recover(f: Awaited<ReturnType<typeof initial>>) {
    f.invoice.status = "paid";
    f.invoice.amountPaid = 4900;
    f.invoice.collected = 4900;
    f.sub.status = "active";
    await Promise.all([f.receive(randomUUID()), f.receive(randomUUID())]);
    const receipt = await claim(f.email);
    expect(receipt.kind).toBe("receipt");
    expect(await authorize(receipt)).toBe(true);
    expect(await finish(receipt)).toBe(true);
    expect(await claim(f.email)).toBeNull();
  }
  it("delivers the first warning once, then the pause without a new Stripe event, then a renewal receipt", async () => {
    const f = await initial();
    const first = Math.floor(Date.now() / 1000) - 86400;
    await f.receive(randomUUID(), "invoice.payment_failed", first);
    await f.receive(randomUUID(), "invoice.payment_failed", first + 600);
    const warning = await claim(f.email);
    expect(warning.kind).toBe("warning");
    expect(Date.parse(warning.deadline)).toBe((first + 7 * 86400) * 1000);
    expect(await authorize(warning)).toBe(true);
    expect(await finish(warning)).toBe(true);
    expect(await claim(f.email)).toBeNull();
    // Move the fixture's deadline past the database clock without another webhook.
    await adminQuery(
      "update public.hone_renewal_invoices set failed_at=now()-interval '168 hours' where invoice_id=$1",
      [f.invoice.id],
    );
    const pause = await claim(f.email);
    expect(pause.kind).toBe("paused");
    expect(await authorize(pause)).toBe(true);
    expect(await finish(pause)).toBe(true);
    expect(await claim(f.email)).toBeNull();
    await recover(f);
  });
  it.each([1, 8])(
    "payment during dispatch suppresses a pending warning or pause (day %i)",
    async (days) => {
      const f = await initial();
      await f.receive(
        randomUUID(),
        "invoice.payment_failed",
        Math.floor(Date.now() / 1000) - days * 86400,
      );
      const pending = await claim(f.email);
      expect(pending.kind).toBe(days === 1 ? "warning" : "paused");
      await recover(f);
      expect(await authorize(pending)).toBe(false);
    },
  );
  it("retries a lost acknowledgement with the same payload only inside the provider window", async () => {
    const f = await fixture();
    await f.receive(randomUUID());
    const receipt = await claim(f.email);
    expect(await authorize(receipt)).toBe(true);
    const expire = () =>
      adminQuery(
        "update public.hone_subscription_notices set retry_at=now() where id=$1",
        [receipt.id],
      );
    await expire();
    const retry = await claim(f.email);
    expect(retry.id).toBe(receipt.id);
    expect(retry.lease).not.toBe(receipt.lease);
    expect(await authorize(retry, "b".repeat(64))).toBe(false);
    expect(await authorize(retry)).toBe(true);
    expect(await finish(receipt)).toBe(false);
    await expire();
    await adminQuery(
      "update public.hone_subscription_notices set first_send_at=now()-interval '24 hours' where id=$1",
      [retry.id],
    );
    expect(await claim(f.email)).toEqual({ needs_review: true });
  });
  it("rechecks the owner's membership and denies ordinary roles access to dispatch", async () => {
    const f = await fixture();
    await f.receive(randomUUID());
    expect(await claim("other@example.test")).toBeNull();
    const notice = await claim(f.email);
    await adminQuery(
      "update public.practitioners set active=false where user_id=$1",
      [f.user],
    );
    expect(await authorize(notice)).toBe(false);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(
        asRole(role, (q) =>
          q("select public.claim_hone_subscription_notice($1)", [f.email]),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, (q) =>
          q("select * from public.hone_due_subscription_notices"),
        ),
      ).rejects.toThrow(/permission denied/);
    }
  });
});
