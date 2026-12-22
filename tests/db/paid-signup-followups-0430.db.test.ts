// HON-70 / #1878 (Sam's signup feedback, 6 Dec): migration 0430, proved at the database. Source contract:
// tests/migrations/paid-signup-followups-0430.test.ts.
//   A  an owner creates ANOTHER studio only by an explicit request; one request token, one attempt; never two checkouts
//      in flight; the first-signup guarantees of 0387/0424 unchanged.
//   B  a NEWLY provisioned Studio-plan studio is listed for Front Desk; nothing else is ever listed by billing, and the
//      platform mode is never touched.
//   C  one "Welcome to Hone" email per studio, across replays, retries and races; paid and admin-created studios.
//   D  cancellation is scheduled for the end of the paid period and can be undone before it; Stripe's newest state wins;
//      the team keeps access until the subscription actually ends; payment-failed and paused emails still go out.
// Billing never changes the platform front_desk mode; this suite changes it only through the harness enableFrontDesk
// fixture, for one receptionist. Every studio it provisions has an @example.test owner and a plan_included seat, which is
// how the rollout-mutation guard of other suites recognises it as a synthetic fixture.

import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, enableFrontDesk, resolveLocalDbUrl, userQuery, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

type Plan = "solo" | "studio";
const applySql = "select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,$8,now()) as result";
const anotherSql = "select public.claim_hone_another_studio($1,$2,$3,'Second studio','Test owner','US') as a";
const ids = () => {
  const n = randomUUID();
  return { event: "evt_" + n, customer: "cus_" + n, subscription: "sub_" + n, invoice: "in_" + n };
};

async function authUser() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
  return { user, email };
}

const pay = async (attempt: string, user: string, plan: Plan, b = ids(), event = b.event) =>
  (await adminQuery(applySql, [event, attempt, user, plan, b.customer, b.subscription, b.invoice, "initial_paid"])).rows[0].result as string;

// A paid owner: first signup, paid, one provisioned studio.
async function paidOwner(plan: Plan = "solo") {
  const { user, email } = await authUser();
  const first = (await adminQuery("select public.claim_hone_signup($1,$2,'First studio','Test owner','US') as a", [user, plan])).rows[0].a;
  const b = ids();
  expect(await pay(first.id, user, plan, b)).toBe("provisioned");
  const studio = (await adminQuery("select studio_id from public.hone_signup_attempts where id=$1", [first.id])).rows[0].studio_id as string;
  return { user, email, attempt: first.id as string, studio, billing: b };
}

const another = async (user: string, plan: Plan, token: string) => (await adminQuery(anotherSql, [user, plan, token])).rows[0].a;
const ownedStudios = async (user: string) =>
  (await adminQuery("select count(*)::int n from public.practitioners where user_id=$1 and role='owner' and active", [user])).rows[0].n as number;
const listed = async (studio: string) =>
  (await adminQuery("select count(*)::int n from public.platform_rollout_studios where rollout_key='front_desk' and studio_id=$1", [studio])).rows[0].n as number;
const welcomeRows = async (studio: string) =>
  (await adminQuery("select * from public.studio_welcome_emails where studio_id=$1", [studio])).rows;
const claimWelcome = async (studio: string) =>
  (await adminQuery("select public.claim_studio_welcome_email($1) as w", [studio])).rows[0].w;
const finishWelcome = async (studio: string, lease: string, sent: boolean) =>
  (await adminQuery("select public.finish_studio_welcome_email($1,$2,$3) as ok", [studio, lease, sent])).rows[0].ok as boolean;
const freezeWelcome = async (studio: string, lease: string, payload: unknown) =>
  (await adminQuery("select public.freeze_studio_welcome_email($1,$2,$3::jsonb) as p", [studio, lease, JSON.stringify(payload)])).rows[0].p;
const lapse = (studio: string) =>
  adminQuery("update public.studio_welcome_emails set lease_until=now()-interval '1 second' where studio_id=$1", [studio]);

describe("0430 A: another studio only by an explicit request, never by accident", () => {
  it("one request token gives one attempt: a double submit, the back button and a returning tab all reach it", async () => {
    const o = await paidOwner("solo");
    const token = randomUUID();
    const [x, y] = await Promise.all([another(o.user, "studio", token), another(o.user, "studio", token)]);
    expect(x.id).toBe(y.id);
    expect(x).toMatchObject({ state: "open", intent: "another", plan: "studio", request: token });
    // A different token while that checkout is open (a second tab that rendered its own choice) gets the SAME attempt.
    expect((await another(o.user, "solo", randomUUID())).id).toBe(x.id);
    expect((await adminQuery("select count(*)::int n from public.hone_signup_attempts where user_id=$1", [o.user])).rows[0].n).toBe(2);

    const b = ids();
    expect(await pay(x.id, o.user, "studio", b)).toBe("provisioned");
    expect(await ownedStudios(o.user)).toBe(2);
    // Redelivery and a second event for the same purchase change nothing.
    expect(await pay(x.id, o.user, "studio", b)).toBe("duplicate");
    expect(await pay(x.id, o.user, "studio", b, "evt_" + randomUUID())).toBe("already_provisioned");
    // The same token after payment returns the paid attempt, never a new one.
    expect(await another(o.user, "studio", token)).toMatchObject({ id: x.id, state: "paid" });
    expect(await ownedStudios(o.user)).toBe(2);
    expect((await adminQuery("select count(*)::int n from public.hone_signup_attempts where user_id=$1", [o.user])).rows[0].n).toBe(2);
  });

  it("a new explicit choice after the first one finished starts a new attempt, so a third studio is possible but only on purpose", async () => {
    const o = await paidOwner("studio");
    const first = await another(o.user, "solo", randomUUID());
    expect(await pay(first.id, o.user, "solo")).toBe("provisioned");
    const second = await another(o.user, "solo", randomUUID());
    expect(second.id).not.toBe(first.id);
    expect(second.state).toBe("open");
  });

  it("a deliberate second studio is provisioned even where R3 would bind or hold a first signup", async () => {
    const o = await paidOwner("solo");
    // The operator also invited this owner to a studio of its own: a FIRST signup would be held (owner works elsewhere).
    const admin = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin studio',$1,$2) returning id", [o.email, "s-" + randomUUID()])).rows[0].id;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'owner',true)", [admin, o.email]);
    const a = await another(o.user, "studio", randomUUID());
    expect(await pay(a.id, o.user, "studio")).toBe("provisioned");
    const row = (await adminQuery("select studio_id, held_at from public.hone_signup_attempts where id=$1", [a.id])).rows[0];
    expect(row.held_at).toBeNull();
    expect(row.studio_id).not.toBe(admin);
    expect(row.studio_id).not.toBe(o.studio);
    // The operator's studio and its invitation are untouched.
    expect((await adminQuery("select status from public.pending_invitations where studio_id=$1", [admin])).rows[0].status).toBe("pending");
  });

  it("is refused to anyone who is not an active owner, to a front desk account, without a token, or with another account's token", async () => {
    const stranger = await authUser();
    expect((await another(stranger.user, "solo", randomUUID())).state).toBe("ineligible");
    const o = await paidOwner("studio");
    expect((await adminQuery("select public.claim_hone_another_studio($1,'solo',null,'S','O','US') as a", [o.user])).rows[0].a.state).toBe("ineligible");
    expect((await adminQuery("select public.claim_hone_another_studio($1,'team',$2,'S','O','US') as a", [o.user, randomUUID()])).rows[0].a.state).toBe("ineligible");
    const token = randomUUID();
    await another(o.user, "solo", token);
    const p = await paidOwner("solo");
    expect((await another(p.user, "solo", token)).state).toBe("ineligible");
    // An owner who is also an active receptionist somewhere never reaches Checkout through this path.
    const q = await paidOwner("solo");
    await enableFrontDesk(o.studio, 1);
    await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name,active) values ($1,$2,'Synthetic Front Desk',true)", [o.studio, q.user]);
    expect((await another(q.user, "solo", randomUUID())).state).toBe("ineligible");
  });

  it("keeps the first-signup guarantees: one live first attempt per account, and never two checkouts in flight", async () => {
    const { user } = await authUser();
    const a = (await adminQuery("select public.claim_hone_signup($1,'solo','S','O','US') as a", [user])).rows[0].a;
    const b = (await adminQuery("select public.claim_hone_signup($1,'studio','S','O','US') as a", [user])).rows[0].a;
    expect(b.id).toBe(a.id);
    await expect(adminQuery(
      "insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,payment_country) values($1,'solo','S','O',$2,'US')", [user, user + "@example.test"],
    )).rejects.toMatchObject({ code: "23505" });
    await expect(adminQuery(
      "insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,intent,request_id,payment_country) values($1,'solo','S','O',$2,'another',$3,'US')",
      [user, user + "@example.test", randomUUID()],
    )).rejects.toMatchObject({ code: "23505" });
    // An 'another' attempt always carries its request token.
    const o = await paidOwner("solo");
    await expect(adminQuery(
      "insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,intent,payment_country) values($1,'solo','S','O',$2,'another','US')", [o.user, o.email],
    )).rejects.toMatchObject({ code: "23514" });
    // A paid owner is still refused the FIRST-signup path.
    expect((await adminQuery("select public.claim_hone_signup($1,'solo','S','O','US') as a", [o.user])).rows[0].a.state).toBe("ineligible");
  });
});

describe("0430 B: Front Desk is listed only for a NEWLY provisioned Studio-plan studio", () => {
  const mode = async () => (await adminQuery("select mode from public.platform_rollouts where key='front_desk'")).rows[0].mode as string;

  it("lists a new Studio-plan studio, audited by billing with ids only, and leaves the platform mode alone", async () => {
    const before = await mode();
    const o = await paidOwner("studio");
    expect(await listed(o.studio)).toBe(1);
    expect(await mode()).toBe(before);
    const audit = (await adminQuery(
      "select actor_email, action, target_type, target_id, metadata from public.admin_action_events where studio_id=$1 and action='platform_rollout_studio_added'", [o.studio],
    )).rows;
    expect(audit).toEqual([{ actor_email: "hone-billing", action: "platform_rollout_studio_added", target_type: "platform_rollout", target_id: "front_desk",
      metadata: { studio_id: o.studio, reason: "new_studio_plan_studio" } }]);
    // The plan's included receptionist seat is the 0387 one, unchanged.
    expect((await adminQuery("select public.front_desk_seat_limit($1) as n", [o.studio])).rows[0].n).toBe(1);
  });

  it("does not list a Solo studio, a Solo to Studio upgrade, a studio the payment bound to, or an admin-made studio", async () => {
    const solo = await paidOwner("solo");
    expect(await listed(solo.studio)).toBe(0);
    await adminQuery("update public.hone_signup_attempts set plan='studio' where id=$1", [solo.attempt]);
    expect(await listed(solo.studio)).toBe(0);

    const { user, email } = await authUser();
    const attempt = (await adminQuery("select public.claim_hone_signup($1,'studio','S','O','US') as a", [user])).rows[0].a;
    const bound = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin studio',$1,$2) returning id", [email, "s-" + randomUUID()])).rows[0].id;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'owner',true)", [bound, email]);
    expect(await pay(attempt.id, user, "studio")).toBe("bound_existing");
    expect(await listed(bound)).toBe(0);

    const admin = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin studio',$1,$2) returning id", ["x" + randomUUID() + "@example.test", "s-" + randomUUID()])).rows[0].id;
    expect((await adminQuery("select public.owe_studio_welcome_email($1,'studio') as ok", [admin])).rows[0].ok).toBe(true);
    expect(await listed(admin)).toBe(0);
  });

  it("never removes or rewrites an existing listing", async () => {
    const pilot = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Pilot',$1,$2) returning id", ["p" + randomUUID() + "@example.test", "s-" + randomUUID()])).rows[0].id;
    const actor = randomUUID();
    await adminQuery("insert into public.platform_rollout_studios(rollout_key,studio_id,added_by) values('front_desk',$1,$2)", [pilot, actor]);
    const snapshot = async () => (await adminQuery("select rollout_key, studio_id, added_by, added_at from public.platform_rollout_studios where studio_id=$1", [pilot])).rows;
    const before = await snapshot();
    await paidOwner("studio");
    expect(await snapshot()).toEqual(before);
    await adminQuery("delete from public.platform_rollout_studios where studio_id=$1", [pilot]);
  });
});

describe("0430 C: one Welcome to Hone email per studio", () => {
  it("is owed once by paid provisioning, survives replays, and is claimed by exactly one of two racing senders", async () => {
    const o = await paidOwner("studio");
    expect(await welcomeRows(o.studio)).toMatchObject([{ plan: "studio", source: "paid", status: "pending", attempts: 0 }]);
    expect(await pay(o.attempt, o.user, "studio", o.billing)).toBe("duplicate");
    expect(await pay(o.attempt, o.user, "studio", o.billing, "evt_" + randomUUID())).toBe("already_provisioned");
    expect(await welcomeRows(o.studio)).toHaveLength(1);

    const [x, y] = await Promise.all([claimWelcome(o.studio), claimWelcome(o.studio)]);
    const won = [x, y].filter(Boolean);
    expect(won).toHaveLength(1);
    expect(won[0]).toMatchObject({ studio: o.studio, studio_name: "First studio", plan: "studio", source: "paid", recipient: o.email, invited: false });
    expect(await finishWelcome(o.studio, won[0].lease, true)).toBe(true);
    expect(await finishWelcome(o.studio, won[0].lease, true)).toBe(false);
    expect(await claimWelcome(o.studio)).toBeNull();
    expect(await welcomeRows(o.studio)).toMatchObject([{ status: "sent", attempts: 1 }]);
  });

  it("an ambiguous send keeps its provider key across the retry; a definite rejection gets a new key after a wait", async () => {
    const o = await paidOwner("solo");
    const first = await claimWelcome(o.studio);
    // No finish (the process died after handing the email over): the lease lapses and the retry reuses the key.
    expect(await claimWelcome(o.studio)).toBeNull();
    await adminQuery("update public.studio_welcome_emails set lease_until=now()-interval '1 second' where studio_id=$1", [o.studio]);
    const retry = await claimWelcome(o.studio);
    expect(retry.delivery_key).toBe(first.delivery_key);
    expect(retry.lease).not.toBe(first.lease);
    // The first lease can no longer settle it.
    expect(await finishWelcome(o.studio, first.lease, true)).toBe(false);
    expect(await finishWelcome(o.studio, retry.lease, false)).toBe(true);
    expect(await claimWelcome(o.studio)).toBeNull();
    await adminQuery("update public.studio_welcome_emails set lease_until=now()-interval '1 second' where studio_id=$1", [o.studio]);
    const third = await claimWelcome(o.studio);
    expect(third.delivery_key).not.toBe(first.delivery_key);
    expect(third.lease).toBeTruthy();
  });

  it("stops after ten attempts", async () => {
    const o = await paidOwner("solo");
    await adminQuery("update public.studio_welcome_emails set attempts=10 where studio_id=$1", [o.studio]);
    expect(await claimWelcome(o.studio)).toBeNull();
  });

  it("the admin path owes it once, addressed to the pending owner invitation until the owner accepts", async () => {
    const owner = "o" + randomUUID() + "@example.test";
    const studio = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin made',$1,$2) returning id", [owner, "s-" + randomUUID()])).rows[0].id;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,display_name,operator_origin) values($1,$2,'owner','Invited owner',true)", [studio, owner]);
    expect((await adminQuery("select public.owe_studio_welcome_email($1,'solo') as ok", [studio])).rows[0].ok).toBe(true);
    expect((await adminQuery("select public.owe_studio_welcome_email($1,'studio') as ok", [studio])).rows[0].ok).toBe(false);
    expect((await adminQuery("select public.owe_studio_welcome_email($1,'team') as ok", [studio])).rows[0].ok).toBe(false);
    expect(await welcomeRows(studio)).toMatchObject([{ plan: "solo", source: "admin" }]);
    expect(await claimWelcome(studio)).toMatchObject({ recipient: owner, owner_name: "Invited owner", invited: true, studio_name: "Admin made" });
  });

  it("a payment that binds to an operator's studio owes nothing (the admin path already did)", async () => {
    const { user, email } = await authUser();
    const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','S','O','US') as a", [user])).rows[0].a;
    const studio = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin studio',$1,$2) returning id", [email, "s-" + randomUUID()])).rows[0].id;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'owner',true)", [studio, email]);
    expect(await pay(attempt.id, user, "solo")).toBe("bound_existing");
    expect(await welcomeRows(studio)).toEqual([]);
  });

  it("the oldest owed email is claimed when no studio is named (the cron drain)", async () => {
    const o = await paidOwner("solo");
    await adminQuery("update public.studio_welcome_emails set created_at=now()-interval '10 years' where studio_id=$1", [o.studio]);
    const w = (await adminQuery("select public.claim_studio_welcome_email(null) as w")).rows[0].w;
    expect(w.studio).toBe(o.studio);
    expect(await finishWelcome(o.studio, w.lease, true)).toBe(true);
  });
});

// Codex P2 4819923160 / 4819923167 (#1878, 7 Dec): the provider answers a repeat of a key with a CHANGED payload as a
// conflict, so every send under one key must carry the same message; and it remembers a key for 24 hours.
describe("0430 E: one frozen welcome message per delivery key, never retried past 23 hours", () => {
  const msg = (to: string, subject: string) => ({ from: "Hone <hello@hone.care>", to, subject, html: "<p>" + subject + "</p>", text: subject });

  it("the first message is frozen under its key; a retry after a rename gets it back; a rejection clears it with the key", async () => {
    const o = await paidOwner("solo");
    const first = await claimWelcome(o.studio);
    const original = msg(o.email, "Welcome to Hone, First studio");
    expect(await freezeWelcome(o.studio, first.lease, original)).toEqual(original);
    expect((await welcomeRows(o.studio))[0].first_send_at).not.toBeNull();
    // The send was ambiguous (no finish); the owner renames the studio; the lease lapses.
    await adminQuery("update public.studios set name='Renamed studio' where id=$1", [o.studio]);
    await lapse(o.studio);
    const retry = await claimWelcome(o.studio);
    expect(retry).toMatchObject({ delivery_key: first.delivery_key, studio_name: "Renamed studio" });
    // A lapsed lease cannot freeze; the live one gets the ORIGINAL message back, not the rebuilt one.
    expect(await freezeWelcome(o.studio, first.lease, msg(o.email, "x"))).toBeNull();
    expect(await freezeWelcome(o.studio, retry.lease, msg(o.email, "Welcome to Hone, Renamed studio"))).toEqual(original);
    expect(await freezeWelcome(o.studio, retry.lease, "not an object")).toBeNull();
    // A definite rejection: a new key, and no message frozen for it yet.
    expect(await finishWelcome(o.studio, retry.lease, false)).toBe(true);
    expect(await welcomeRows(o.studio)).toMatchObject([{ status: "pending", payload: null, first_send_at: null }]);
    await lapse(o.studio);
    const third = await claimWelcome(o.studio);
    expect(third.delivery_key).not.toBe(first.delivery_key);
    const renamed = msg(o.email, "Welcome to Hone, Renamed studio");
    expect(await freezeWelcome(o.studio, third.lease, renamed)).toEqual(renamed);
    expect(await finishWelcome(o.studio, third.lease, true)).toBe(true);
    expect(await welcomeRows(o.studio)).toMatchObject([{ status: "sent", payload: renamed }]);
  });

  it("23 hours after the first send an unfinished email is never sent again: 'unconfirmed', and the freeze refuses", async () => {
    const o = await paidOwner("solo");
    const w = await claimWelcome(o.studio);
    expect(await freezeWelcome(o.studio, w.lease, msg(o.email, "s"))).not.toBeNull();
    await adminQuery("update public.studio_welcome_emails set first_send_at=now()-interval '23 hours' where studio_id=$1", [o.studio]);
    // Still leased, but past the window: nothing may be handed to the provider under that key.
    expect(await freezeWelcome(o.studio, w.lease, msg(o.email, "s"))).toBeNull();
    await lapse(o.studio);
    expect(await claimWelcome(o.studio)).toBeNull();
    expect(await welcomeRows(o.studio)).toMatchObject([{ status: "unconfirmed", lease: null, sent_at: null }]);
    expect(await claimWelcome(o.studio)).toBeNull();
  });

  it("inside the window the retry keeps its key; a row never handed over (nothing frozen) is retried at any age", async () => {
    const o = await paidOwner("solo");
    const w = await claimWelcome(o.studio);
    await freezeWelcome(o.studio, w.lease, msg(o.email, "s"));
    await adminQuery("update public.studio_welcome_emails set first_send_at=now()-interval '22 hours 59 minutes', lease_until=now()-interval '1 second' where studio_id=$1", [o.studio]);
    expect((await claimWelcome(o.studio)).delivery_key).toBe(w.delivery_key);

    const p = await paidOwner("solo");
    await claimWelcome(p.studio);
    await adminQuery("update public.studio_welcome_emails set created_at=now()-interval '3 days', lease_until=now()-interval '1 second' where studio_id=$1", [p.studio]);
    expect(await claimWelcome(p.studio)).toMatchObject({ studio: p.studio });
  });
});

// Codex P2 4817689370: a paid owner's membership records their acceptance of the current policies, as an invited owner's does.
describe("0430 E: the owner's acceptance of the current policies", () => {
  const versions = async () => (await adminQuery("select public.current_terms_version() t, public.current_privacy_version() p")).rows[0];
  const consent = async (attempt: string) =>
    (await adminQuery("select terms_accepted_at, terms_version, privacy_accepted_at, privacy_version from public.hone_signup_attempts where id=$1", [attempt])).rows[0];
  const ownerConsent = async (user: string, studio: string) =>
    (await adminQuery("select terms_accepted_at, terms_version, privacy_accepted_at, privacy_version from public.practitioners where user_id=$1 and studio_id=$2 and role='owner'", [user, studio])).rows[0];

  it("each purchase command records the server's current versions, and the provisioned owner membership carries them", async () => {
    const v = await versions();
    const o = await paidOwner("solo");
    const first = await consent(o.attempt);
    expect(first).toMatchObject({ terms_version: v.t, privacy_version: v.p });
    expect(first.terms_accepted_at).not.toBeNull();
    expect(await ownerConsent(o.user, o.studio)).toEqual(first);

    const x = await another(o.user, "studio", randomUUID());
    const second = await consent(x.id);
    expect(second).toMatchObject({ terms_version: v.t, privacy_version: v.p });
    expect(await pay(x.id, o.user, "studio")).toBe("provisioned");
    const studio = (await adminQuery("select studio_id from public.hone_signup_attempts where id=$1", [x.id])).rows[0].studio_id;
    expect(await ownerConsent(o.user, studio)).toEqual(second);
  });

  it("a paid purchase is never restamped, and the acceptance columns are all set or all empty", async () => {
    const o = await paidOwner("solo");
    const before = await consent(o.attempt);
    await adminQuery("select public.hone_stamp_signup_consent($1)", [o.attempt]);
    expect(await consent(o.attempt)).toEqual(before);
    await expect(adminQuery("update public.hone_signup_attempts set privacy_version=null where id=$1", [o.attempt]))
      .rejects.toThrow(/hone_signup_attempts_consent_shape/);
  });
});

// Codex P2 4818364629: the admin path's owner check and invitation and paid provisioning's choice of studio serialize on one
// owner lock, so neither acts on the other's half-made state and no second studio appears that nobody asked for.
describe("0430 E: one owner lock for paid provisioning and the admin path's invitation", () => {
  const invite = (q: Pool | PoolClient, studio: string, email: string, second: boolean) =>
    q.query<{ r: string }>("select public.hone_admin_invite_studio_owner($1,$2,'Invited owner',$3) as r", [studio, email, second])
      .then((x) => x.rows[0].r);
  const adminStudio = async (email: string) =>
    (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin made',$1,$2) returning id", [email, "s-" + randomUUID()])).rows[0].id as string;
  const invitations = async (email: string) =>
    (await adminQuery("select studio_id from public.pending_invitations where lower(email)=lower($1) and status='pending'", [email])).rows;

  it("invites when the email has nothing else, ignoring the studio being made; refuses an open purchase unless confirmed", async () => {
    const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 2 });
    try {
      const fresh = "o" + randomUUID() + "@example.test";
      const s1 = await adminStudio(fresh);
      expect(await invite(pool, s1, fresh, false)).toBe("invited");
      expect(await invitations(fresh)).toEqual([{ studio_id: s1 }]);

      const { user, email } = await authUser();
      await adminQuery("select public.claim_hone_signup($1,'solo','S','O','US')", [user]);
      const s2 = await adminStudio(email);
      expect(await invite(pool, s2, email, false)).toBe("needs_confirmation");
      expect(await invitations(email)).toEqual([]);
      expect(await invite(pool, s2, email, true)).toBe("invited");
      expect(await invite(pool, randomUUID(), "x" + randomUUID() + "@example.test", false)).toBe("refused");
    } finally {
      await pool.end();
    }
  });

  it("a payment provisioning first: the invitation waits for it, then refuses without confirmation, so no second studio", async () => {
    const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 3 });
    const payer = await pool.connect();
    try {
      const { user, email } = await authUser();
      const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','S','O','US') as a", [user])).rows[0].a;
      // The operator's page checked before the purchase existed, then made its studio.
      const studio = await adminStudio(email);
      const b = ids();
      await payer.query("begin");
      expect((await payer.query(applySql, [b.event, attempt.id, user, "solo", b.customer, b.subscription, b.invoice, "initial_paid"])).rows[0].result)
        .toBe("provisioned");
      let settled = false;
      const pending = invite(pool, studio, email, false).then((r) => { settled = true; return r; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false);
      await payer.query("commit");
      expect(await pending).toBe("needs_confirmation");
      expect(await invitations(email)).toEqual([]);
      expect(await ownedStudios(user)).toBe(1);
    } finally {
      payer.release();
      await pool.end();
    }
  });

  it("an invitation made first: the payment waits for it, then pays for the operator's studio instead of making another", async () => {
    const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 3 });
    const inviter = await pool.connect();
    try {
      const { user, email } = await authUser();
      const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','S','O','US') as a", [user])).rows[0].a;
      const studio = await adminStudio(email);
      await inviter.query("begin");
      expect(await invite(inviter, studio, email, true)).toBe("invited");
      const b = ids();
      let settled = false;
      const paying = pool.query(applySql, [b.event, attempt.id, user, "solo", b.customer, b.subscription, b.invoice, "initial_paid"])
        .then((r) => { settled = true; return r.rows[0].result as string; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false);
      await inviter.query("commit");
      expect(await paying).toBe("bound_existing");
      expect((await adminQuery("select studio_id from public.hone_signup_attempts where id=$1", [attempt.id])).rows[0].studio_id).toBe(studio);
      expect(await ownedStudios(user)).toBe(0);
    } finally {
      inviter.release();
      await pool.end();
    }
  });
});

describe("0430 D: cancel at the end of the paid period, with undo", () => {
  const request = async (o: Awaited<ReturnType<typeof paidOwner>>, target: string, version: string | null = null, actor = o.user) =>
    (await userQuery(actor, "select public.request_hone_subscription_change($1,$2,$3,null) as d", [o.studio, target, version])).rows[0].d;
  const claimChange = async (id: string) => (await adminQuery("select public.claim_hone_subscription_change($1) as j", [id])).rows[0].j;
  const finishCancel = async (id: string, applied: boolean, cancelAt: string | null, at = new Date().toISOString()) =>
    (await adminQuery("select public.finish_hone_cancel_change($1,$2,$3,$4) as ok", [id, applied, cancelAt, at])).rows[0].ok as boolean;
  const record = async (o: Awaited<ReturnType<typeof paidOwner>>, cancelAt: string | null, at: string) =>
    (await adminQuery("select public.record_hone_cancel_schedule($1,$2,$3,$4,$5,$6) as ok",
      [o.billing.subscription, o.billing.customer, o.attempt, o.user, cancelAt, at])).rows[0].ok as boolean;
  const status = async (o: Awaited<ReturnType<typeof paidOwner>>) =>
    (await userQuery(o.user, "select public.my_hone_billing_status($1) as s", [o.studio])).rows[0].s;
  const row = async (o: Awaited<ReturnType<typeof paidOwner>>) =>
    (await adminQuery("select cancel_at, cancel_schedule_id, canceled_at, change_target, change_id from public.hone_signup_attempts where id=$1", [o.attempt])).rows[0];
  const due = async (o: Awaited<ReturnType<typeof paidOwner>>, kind: string) =>
    (await adminQuery("select d.* from public.hone_due_subscription_notices d join public.hone_subscription_notices n on n.id=d.id where n.attempt_id=$1 and d.kind=$2", [o.attempt, kind])).rows;
  // Each booking gets its own slot: a studio's appointments may not overlap (no_overlapping_appointments_studio_wide),
  // and one test books the same studio before and after a restart.
  let slot = 0;
  const book = async (o: Awaited<ReturnType<typeof paidOwner>>) => {
    const practitioner = (await adminQuery("select id from public.practitioners where studio_id=$1 and user_id=$2", [o.studio, o.user])).rows[0].id;
    const client = (await adminQuery("insert into public.clients(studio_id,name) values($1,'Example') returning id", [o.studio])).rows[0].id;
    slot += 1;
    return adminQuery(
      "insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes) " +
        "select $1,$2,$3,s,s+interval '1 hour',60 from (select date_trunc('hour',now())+interval '30 days'+$4::int*interval '2 hours' as s) t returning id",
      [o.studio, client, practitioner, slot],
    );
  };
  const periodEnd = () => new Date(Date.now() + 20 * 86400_000).toISOString();

  it("schedules, keeps access, shows the date, undoes, and schedules again, idempotently", async () => {
    const o = await paidOwner("studio");
    const ask = await request(o, "cancel");
    expect(ask.result).toBe("pending");
    expect(await request(o, "cancel")).toEqual(ask);
    const job = await claimChange(ask.id);
    expect(job.target).toBe("cancel");
    const end = periodEnd();
    expect(await finishCancel(ask.id, true, end)).toBe(true);
    expect(await finishCancel(ask.id, true, end)).toBe(false);

    const r = await row(o);
    expect(r.canceled_at).toBeNull();
    expect(r.change_target).toBeNull();
    expect(new Date(r.cancel_at).toISOString()).toBe(end);
    expect(await status(o)).toMatchObject({ status: "canceling", cancel_at: expect.anything() });
    expect(new Date((await status(o)).cancel_at).toISOString()).toBe(end);
    // The team keeps working until the period ends.
    await book(o);
    // Asking again changes nothing; a tier change waits for the undo.
    expect(await request(o, "cancel", ask.id)).toMatchObject({ result: "scheduled" });
    expect(await request(o, "solo", ask.id)).toEqual({ result: "cancel_scheduled" });
    // One confirmation email, showing the paid-through date (the deadline authorize binds).
    const notice = await due(o, "cancel_scheduled");
    expect(notice).toHaveLength(1);
    expect(new Date(notice[0].deadline).toISOString()).toBe(end);
    expect(new Date(notice[0].cancel_at).toISOString()).toBe(end);
    expect(notice[0].invoice_id).toBe(r.cancel_schedule_id);
    // The worker reads the notice through 0387's claim (to_jsonb of the view row), so the date and the plan reach the email.
    // The initial receipt is due too; settle it so the claim is this notice's.
    await adminQuery("update public.hone_subscription_notices set sent_at=now() where attempt_id=$1 and kind='receipt'", [o.attempt]);
    const claimed = (await adminQuery("select public.claim_hone_subscription_notice($1) as n", [o.email])).rows[0].n;
    expect(claimed).toMatchObject({ kind: "cancel_scheduled", plan: "studio", invoice_id: r.cancel_schedule_id, studio_id: o.studio });
    expect(new Date(claimed.cancel_at).toISOString()).toBe(end);
    expect(new Date(claimed.deadline).toISOString()).toBe(end);
    await adminQuery("update public.hone_subscription_notices set lease=null, retry_at=now() where id=$1", [claimed.id]);

    // Undo before the end date.
    const undo = await request(o, "resume", ask.id);
    expect(undo.result).toBe("pending");
    expect((await claimChange(undo.id)).target).toBe("resume");
    expect(await finishCancel(undo.id, true, null)).toBe(true);
    expect((await row(o)).cancel_at).toBeNull();
    expect((await status(o)).status).toBe("active");
    // The schedule's email is no longer due once it is undone.
    expect(await due(o, "cancel_scheduled")).toEqual([]);
    expect(await request(o, "resume", undo.id)).toEqual({ result: "unchanged" });

    // Cancelling again is a new schedule and owes its own email.
    const again = await request(o, "cancel", undo.id);
    expect(again.result).toBe("pending");
    await claimChange(again.id);
    expect(await finishCancel(again.id, true, end)).toBe(true);
    const second = await row(o);
    expect(second.cancel_schedule_id).not.toBe(r.cancel_schedule_id);
    expect((await due(o, "cancel_scheduled")).map((n) => n.invoice_id)).toEqual([second.cancel_schedule_id]);
  });

  it("refuses a settlement that contradicts its request, and a refused request changes nothing", async () => {
    const o = await paidOwner("solo");
    const ask = await request(o, "cancel");
    await claimChange(ask.id);
    await expect(finishCancel(ask.id, true, null)).rejects.toThrow("cancel_schedule_mismatch");
    expect(await finishCancel(ask.id, false, null)).toBe(true);
    expect(await row(o)).toMatchObject({ cancel_at: null, change_target: null, canceled_at: null });
  });

  it("mirrors Stripe's own updates, newest first, and settles a pending request whose settlement was lost", async () => {
    const o = await paidOwner("studio");
    const ask = await request(o, "cancel");
    const end = periodEnd();
    const t1 = new Date(Date.now() - 60_000).toISOString();
    const t0 = new Date(Date.now() - 120_000).toISOString();
    // Stripe applied it and told us before the worker settled: the webhook settles the pending request.
    expect(await record(o, end, t1)).toBe(true);
    expect(await row(o)).toMatchObject({ change_target: null });
    expect(await finishCancel(ask.id, true, end)).toBe(false);
    // An older event arriving late is ignored.
    expect(await record(o, null, t0)).toBe(false);
    expect((await row(o)).cancel_at).not.toBeNull();
    // An undo made in Stripe itself (newer) is mirrored.
    expect(await record(o, null, new Date().toISOString())).toBe(true);
    expect((await row(o)).cancel_at).toBeNull();
    // Another account's subscription is never touched.
    const p = await paidOwner("solo");
    expect((await adminQuery("select public.record_hone_cancel_schedule($1,$2,$3,$4,$5,now()) as ok",
      [p.billing.subscription, p.billing.customer, o.attempt, o.user, end])).rows[0].ok).toBe(false);
  });

  it("locks new work only once the subscription actually ends, and then refuses undo and further schedules", async () => {
    const o = await paidOwner("studio");
    expect(await record(o, new Date(Date.now() - 1000).toISOString(), new Date().toISOString())).toBe(true);
    // The end date has passed but Stripe has not ended it yet: still no lock, and undo is no longer offered.
    await book(o);
    expect(await request(o, "resume", null)).toEqual({ result: "unchanged" });
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.billing.subscription, o.billing.customer, o.attempt, o.user]);
    expect((await status(o)).status).toBe("canceled");
    await expect(book(o)).rejects.toThrow("subscription_canceled");
    expect(await request(o, "resume", null)).toEqual({ result: "canceled" });
    expect(await record(o, null, new Date(Date.now() + 1000).toISOString())).toBe(false);
    // Restarting (0389) starts the new subscription with no schedule left over from the one that ended.
    const restart = (await adminQuery("select public.claim_hone_restart($1,$2,null) as r", [o.studio, o.user])).rows[0].r;
    expect((await adminQuery("select public.apply_hone_restart_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now(),$7) as r",
      ["evt_" + randomUUID(), o.attempt, o.user, o.billing.customer, "sub_" + randomUUID(), "in_" + randomUUID(), restart.id])).rows[0].r).toBe("restarted");
    expect(await row(o)).toMatchObject({ cancel_at: null, cancel_schedule_id: null, canceled_at: null });
    expect((await status(o)).status).toBe("active");
    await book(o);
  });

  it("keeps the payment-failed and paused emails and the seven-day unpaid lock during a scheduled cancellation", async () => {
    const o = await paidOwner("solo");
    expect(await record(o, periodEnd(), new Date().toISOString())).toBe(true);
    const invoice = "in_" + randomUUID();
    expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'renewal_failed',now()) as r",
      ["evt_" + randomUUID(), o.attempt, o.user, o.billing.customer, o.billing.subscription, invoice])).rows[0].r).toBe("recorded");
    expect(await due(o, "warning")).toHaveLength(1);
    expect((await status(o)).status).toBe("past_due");
    expect((await status(o)).cancel_at).not.toBeNull();
    await adminQuery("update public.hone_renewal_invoices set failed_at=now()-interval '8 days' where invoice_id=$1", [invoice]);
    expect(await due(o, "warning")).toEqual([]);
    expect(await due(o, "paused")).toHaveLength(1);
    expect((await status(o)).status).toBe("paused");
    await expect(book(o)).rejects.toThrow("subscription_payment_required");
  });

  it("is owner-only, as every subscription change is", async () => {
    const o = await paidOwner("solo");
    const stranger = await authUser();
    expect(await request(o, "cancel", null, stranger.user)).toBeNull();
    expect(await request(o, "resume", null, stranger.user)).toBeNull();
  });
});

describe("0430 grants", () => {
  const service = [
    "public.claim_hone_another_studio(uuid,text,uuid,text,text,text)",
    "public.owe_studio_welcome_email(uuid,text)",
    "public.claim_studio_welcome_email(uuid)",
    "public.finish_studio_welcome_email(uuid,uuid,boolean)",
    "public.finish_hone_cancel_change(uuid,boolean,timestamptz,timestamptz)",
    "public.record_hone_cancel_schedule(text,text,uuid,uuid,timestamptz,timestamptz)",
    "public.freeze_studio_welcome_email(uuid,uuid,jsonb)",
    "public.hone_admin_invite_studio_owner(uuid,text,text,boolean)",
  ];
  const privileges = async (sig: string) => Object.fromEntries((await adminQuery(
    `select r, has_function_privilege(r, '${sig}', 'execute') as ok from unnest(array['anon','authenticated','service_role']) r`,
  )).rows.map((x: { r: string; ok: boolean }) => [x.r, x.ok]));

  it("the new commands are service_role only, and the schedule writer is callable by no API role", async () => {
    for (const sig of service) expect(await privileges(sig)).toEqual({ anon: false, authenticated: false, service_role: true });
    for (const internal of ["public.hone_set_cancel_schedule(uuid,timestamptz,timestamptz)", "public.hone_stamp_signup_consent(uuid)",
      "public.hone_lock_owner_signup(text)"]) {
      expect(await privileges(internal), internal).toEqual({ anon: false, authenticated: false, service_role: false });
    }
  });

  it("the replaced commands keep their grants", async () => {
    expect(await privileges("public.claim_hone_signup(uuid,text,text,text,text)")).toEqual({ anon: false, authenticated: false, service_role: true });
    expect(await privileges("public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)")).toEqual({ anon: false, authenticated: false, service_role: true });
    expect(await privileges("public.hone_finish_paid_attempt(uuid,uuid,text,text,text)")).toEqual({ anon: false, authenticated: false, service_role: false });
    expect(await privileges("public.request_hone_subscription_change(uuid,text,uuid,text)")).toMatchObject({ anon: false, authenticated: true });
    expect(await privileges("public.my_hone_billing_status(uuid)")).toMatchObject({ anon: false, authenticated: true });
  });

  it("no API role can read or write the welcome email table", async () => {
    const rows = (await adminQuery(
      `select r, has_table_privilege(r, 'public.studio_welcome_emails', 'select') s, has_table_privilege(r, 'public.studio_welcome_emails', 'insert') i,
              has_table_privilege(r, 'public.studio_welcome_emails', 'update') u from unnest(array['anon','authenticated','service_role']) r`,
    )).rows;
    for (const x of rows) expect(x).toMatchObject({ s: false, i: false, u: false });
  });
});
