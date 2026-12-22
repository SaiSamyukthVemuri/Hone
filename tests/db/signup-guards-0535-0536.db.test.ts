// QA-P10-01 (Sam, 17 Dec 2026): an existing account must prove it owns its email before it is linked to another
// studio or an invitation, and legitimate multi-studio access stays open. 0535 guards the invitation link authority;
// 0536 guards the paid signup and another-studio claims. Proof of ownership is a confirmed email AND an auth identity
// for that email marked email_verified, or a sign-in session that proved the inbox (email code, link or Google) for
// accounts the admin API made. A password is not refused. Synthetic accounts and studios only.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

type Account = { confirmed: boolean; verified: boolean; password?: string | null; identityEmail?: string; signedInBy?: string };

async function account(a: Account) {
  const id = randomUUID();
  const email = `${id}@example.test`;
  await adminQuery("insert into auth.users(id,email,email_confirmed_at,encrypted_password) values($1,$2,case when $3 then now() else null end,$4)",
    [id, email, a.confirmed, a.password ?? null]);
  await adminQuery(
    `insert into auth.identities(provider_id,user_id,identity_data,provider)
     values($1::text,$1::uuid,jsonb_build_object('sub',$1::text,'email',$2::text,'email_verified',$3::boolean),'email')`,
    [id, a.identityEmail ?? email, a.verified],
  );
  if (a.signedInBy) {
    const session = randomUUID();
    await adminQuery("insert into auth.sessions(id,user_id,created_at,updated_at) values($1,$2,now(),now())", [session, id]);
    await adminQuery(
      "insert into auth.mfa_amr_claims(id,session_id,created_at,updated_at,authentication_method) values($1,$2,now(),now(),$3)",
      [randomUUID(), session, a.signedInBy],
    );
  }
  return { id, email };
}

const accept = async (user: string, invitation: string) =>
  (await adminQuery("select public.admin_accept_pending_invitation($1,$2) as r", [user, invitation])).rows[0].r;
const invite = async (studio: string, email: string, role = "practitioner") =>
  (await adminQuery("insert into public.pending_invitations(studio_id,email,role) values($1,$2,$3) returning id", [studio, email, role])).rows[0].id as string;
const memberships = async (user: string) =>
  (await adminQuery("select studio_id, role from public.practitioners where user_id=$1 and active order by created_at", [user])).rows;

async function owner(a: Account = { confirmed: true, verified: true }) {
  const { studioId: studio } = await seedStudio("guard-home");
  const u = await account(a);
  await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Owner',$3,'owner',true)",
    [studio, u.id, u.email]);
  return { ...u, studio };
}

const claimFirst = async (user: string) =>
  (await adminQuery("select public.claim_hone_signup($1,'solo','Guard studio','Test owner','US') as a", [user])).rows[0].a;
const claimAnother = async (user: string) =>
  (await adminQuery("select public.claim_hone_another_studio($1,'solo',$2,'Second studio','Test owner','US') as a", [user, randomUUID()])).rows[0].a;

describe("0535: an invitation links only to an account that proves it owns the email", () => {
  it("an owner of one studio, verified and holding a password, accepts an invitation to a second studio", async () => {
    const o = await owner({ confirmed: true, verified: true, password: "synthetic-credential-marker" });
    const { studioId: second } = await seedStudio("guard-second");
    const invitation = await invite(second, o.email);
    expect(await accept(o.id, invitation)).toMatchObject({ status: "linked" });
    expect((await memberships(o.id)).map((m) => m.studio_id)).toEqual(expect.arrayContaining([o.studio, second]));
  });

  it("a new passwordless verified account accepts an owner invitation", async () => {
    const u = await account({ confirmed: true, verified: true });
    const { studioId } = await seedStudio("guard-owner-invite");
    expect(await accept(u.id, await invite(studioId, u.email, "owner"))).toMatchObject({ status: "linked", role: "owner" });
  });

  it.each([
    ["unconfirmed", { confirmed: false, verified: true }],
    ["unverified", { confirmed: true, verified: false }],
    ["verified for another address", { confirmed: true, verified: true, identityEmail: "someone-else@example.test" }],
  ] as const)("refuses an %s account and leaves the invitation pending", async (_label, a) => {
    const o = await owner(a);
    const { studioId: second } = await seedStudio("guard-refused");
    const invitation = await invite(second, o.email);
    expect(await accept(o.id, invitation)).toEqual({ status: "conflict", choose_studio: false });
    expect((await memberships(o.id)).map((m) => m.studio_id)).toEqual([o.studio]);
    expect((await adminQuery("select status from public.pending_invitations where id=$1", [invitation])).rows[0].status).toBe("pending");
  });

  it("an unconfirmed account links once its email is confirmed and verified", async () => {
    const u = await account({ confirmed: false, verified: false });
    const { studioId } = await seedStudio("guard-later");
    const invitation = await invite(studioId, u.email);
    expect(await accept(u.id, invitation)).toEqual({ status: "conflict", choose_studio: false });
    await adminQuery("delete from auth.identities where user_id=$1", [u.id]);
    await verifyAuthUser(u.id);
    expect(await accept(u.id, invitation)).toMatchObject({ status: "linked" });
  });

  it.each(["otp", "magiclink", "oauth"])(
    "an admin-created account whose identity is not marked verified accepts once it signs in by %s",
    async (method) => {
      const o = await owner({ confirmed: true, verified: false, signedInBy: method });
      const { studioId: second } = await seedStudio("guard-admin-created");
      expect(await accept(o.id, await invite(second, o.email))).toMatchObject({ status: "linked" });
    },
  );

  it.each([
    ["confirmed but signed in only by password", { confirmed: true, verified: false, signedInBy: "password" }],
    ["unconfirmed, even with an email-code session", { confirmed: false, verified: false, signedInBy: "otp" }],
  ] as const)("still refuses an account %s", async (_label, a) => {
    const o = await owner(a);
    const { studioId: second } = await seedStudio("guard-admin-refused");
    expect(await accept(o.id, await invite(second, o.email))).toEqual({ status: "conflict", choose_studio: false });
  });

  it.each(["anon", "authenticated"] as const)("keeps the link authority private from %s", async (role) => {
    await expect(asRole(role, (query) => query(
      "select public.link_invited_membership(null,null,null::public.pending_invitations,null,null,null,null,null)",
    ))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("0536: a paid signup or another-studio claim starts only for a verified account", () => {
  it("a verified owner holding a password starts another studio", async () => {
    const o = await owner({ confirmed: true, verified: true, password: "synthetic-credential-marker" });
    expect(await claimAnother(o.id)).toMatchObject({ state: "open", intent: "another" });
  });

  it("a verified new account holding a password starts its first studio", async () => {
    const u = await account({ confirmed: true, verified: true, password: "synthetic-credential-marker" });
    expect(await claimFirst(u.id)).toMatchObject({ state: "open" });
  });

  it.each([
    ["unconfirmed", { confirmed: false, verified: true }],
    ["unverified", { confirmed: true, verified: false }],
    ["verified for another address", { confirmed: true, verified: true, identityEmail: "someone-else@example.test" }],
  ] as const)("refuses an %s account on both claims, and starts no attempt", async (_label, a) => {
    const u = await account(a);
    expect(await claimFirst(u.id)).toEqual({ state: "ineligible" });
    const o = await owner(a);
    expect(await claimAnother(o.id)).toEqual({ state: "ineligible" });
    const attempts = await adminQuery("select count(*)::int n from public.hone_signup_attempts where user_id = any($1)", [[u.id, o.id]]);
    expect(attempts.rows[0].n).toBe(0);
  });
  it("an admin-created account whose identity is not marked verified starts a studio once it signs in by email code", async () => {
    const u = await account({ confirmed: true, verified: false, signedInBy: "otp" });
    expect(await claimFirst(u.id)).toMatchObject({ state: "open" });
    const o = await owner({ confirmed: true, verified: false, signedInBy: "otp" });
    expect(await claimAnother(o.id)).toMatchObject({ state: "open", intent: "another" });
  });

  it("still refuses an unverified account signed in only by password on both claims", async () => {
    const a = { confirmed: true, verified: false, signedInBy: "password" };
    expect(await claimFirst((await account(a)).id)).toEqual({ state: "ineligible" });
    expect(await claimAnother((await owner(a)).id)).toEqual({ state: "ineligible" });
  });
});
