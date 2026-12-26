// 0601: an owner pays for the studio they already have, and only for that one; and an owner who asks for another studio while
// an ordinary Checkout is open pays for that other studio.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedMember, seedStudio, verifyAuthUser } from "./helpers/harness";
import { person } from "./helpers/studio-offers";

afterAll(closePool);
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
const another = async (user: string, token = randomUUID()) =>
  (await one("select public.claim_hone_another_studio($1,'studio',$2,'Second studio','Test owner','US') as a", [user, token])).a;
const useForAnother = async (attempt: string, user: string, token = randomUUID()) =>
  (await one("select public.use_hone_checkout_for_another_studio($1,$2,$3) as ok", [attempt, user, token])).ok as boolean;
const heldPurchase = async (attempt: string) => (await one("select public.hone_held_purchase($1) as h", [attempt])).h;
const pay = async (attempt: string, user: string, plan = "studio") => {
  const n = randomUUID();
  return (await one("select public.apply_hone_billing_invoice($1,$2,$3,$7,$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + n, attempt, user, "cus_" + n, "sub_" + n, "in_" + n, plan])).r as string;
};
/** An ordinary Checkout that was open before its buyer became the owner of a studio. */
async function buyerWithStudio(country = "CA") {
  const email = "owner-" + randomUUID().slice(0, 12) + "@example.test";
  const user = await person(email);
  const first = (await one("select public.claim_hone_signup($1,'studio','First studio','Test owner',$2) as a", [user, country])).a;
  const { studioId: studio } = await seedStudio("open-checkout");
  await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Owner',$3,'owner',true)", [studio, user, email]);
  return { user, studio, first };
}
const attempt = (id: string) => one("select intent, request_id, state, studio_id, held_at, held_reason, target_studio_id, plan from public.hone_signup_attempts where id=$1", [id]);

describe("0601, another studio", () => {
  it("the payment opens the new studio and never goes to the one they have", async () => {
    const { user, studio, first } = await buyerWithStudio();
    const token = randomUUID();
    expect(await another(user, token)).toMatchObject({ id: first.id, state: "open", intent: "first" });
    expect(await useForAnother(first.id, user, token)).toBe(true);
    expect(await another(user, token)).toMatchObject({ id: first.id, state: "open", intent: "another", request: token });
    expect(await pay(first.id, user)).toBe("provisioned");
    const paid = await attempt(first.id);
    expect(paid.state).toBe("paid");
    expect(paid.studio_id).not.toBe(studio);
  });

  it("a request that ends without a payment page leaves the ordinary purchase as it was", async () => {
    const { user, studio, first } = await buyerWithStudio();
    expect((await another(user)).id).toBe(first.id);
    expect(await attempt(first.id)).toMatchObject({ intent: "first", request_id: null });
    expect(await pay(first.id, user)).toBe("bound_existing");
    expect((await attempt(first.id)).studio_id).toBe(studio);
  });

  it("only the buyer's own open purchase changes, and only while they own a studio", async () => {
    const { user, first } = await buyerWithStudio();
    const stranger = await buyerWithStudio();
    expect(await useForAnother(first.id, stranger.user)).toBe(false);
    await adminQuery("update public.practitioners set active=false where user_id=$1", [user]);
    expect(await useForAnother(first.id, user)).toBe(false);
    expect(await attempt(first.id)).toMatchObject({ intent: "first", request_id: null });
  });

  it("without that request the ordinary purchase is what it was", async () => {
    const { user, studio, first } = await buyerWithStudio();
    expect(await pay(first.id, user)).toBe("bound_existing");
    expect(await attempt(first.id)).toMatchObject({ intent: "first", request_id: null, state: "paid", studio_id: studio });
  });

  it("a held purchase is not changed, and the server can read why it is held", async () => {
    const { user, studio, first } = await buyerWithStudio("US");
    expect(await pay(first.id, user)).toBe("held");
    expect((await another(user)).id).toBe(first.id);
    expect(await useForAnother(first.id, user)).toBe(false);
    expect(await attempt(first.id)).toMatchObject({ intent: "first", request_id: null });
    expect(await heldPurchase(first.id)).toEqual({ reason: "studio_currency", intent: "first", studio });
  });

});

const choose = async (user: string, studio: string, o: { plan?: string; country?: string | null; token?: string } = {}) =>
  (await one("select public.claim_hone_studio_plan($1,$2,$3,$4,'Test owner',$5) as a",
    [user, studio, o.plan ?? "studio", o.token ?? randomUUID(), o.country === undefined ? null : o.country])).a;
/** A studio from before agreements: one owner, no purchase. */
async function studioWithOwner(label = "existing", known = true) {
  const s = await seedStudio(label, { verifiedPaymentJurisdiction: known });
  await verifyAuthUser(s.userId);
  return { user: s.userId, studio: s.studioId, seeded: s };
}
const secondOwner = async (s: Awaited<ReturnType<typeof studioWithOwner>>) => {
  const { userId } = await seedMember(s.seeded, "second");
  await adminQuery("update public.practitioners set role='owner' where user_id=$1", [userId]);
  await verifyAuthUser(userId);
  return userId;
};
const invite = (studio: string, role: string, email = randomUUID() + "@example.test") =>
  adminQuery("insert into public.pending_invitations(studio_id,email,role,status) values($1,$2,$3,'pending')", [studio, email, role]);
const studiosOf = async (user: string) => Number((await one("select count(*) as n from public.practitioners where user_id=$1", [user])).n);

describe("0601, a plan for the studio they have", () => {
  it("the payment pays for that studio; nothing else about it changes and no second studio is made", async () => {
    const { user, studio } = await studioWithOwner();
    const facts = () => one(`select to_jsonb(s) as studio, (select count(*) from public.clients c where c.studio_id=s.id) as clients,
      (select jsonb_agg(to_jsonb(p) order by p.id) from public.practitioners p where p.studio_id=s.id) as team,
      (select to_jsonb(j) from public.studio_payment_jurisdictions j where j.studio_id=s.id) as country from public.studios s where s.id=$1`, [studio]);
    const before = await facts();
    const token = randomUUID();
    const chosen = await choose(user, studio, { token });
    expect(chosen).toMatchObject({ state: "open", intent: "existing", target: studio, plan: "studio", country: "CA", held: false });
    expect((await choose(user, studio, { token })).id).toBe(chosen.id);
    expect((await choose(user, studio)).id).toBe(chosen.id);
    expect(await pay(chosen.id, user)).toBe("bound_existing");
    expect(await attempt(chosen.id)).toMatchObject({ state: "paid", studio_id: studio, target_studio_id: studio });
    expect(await studiosOf(user)).toBe(1);
    expect(await facts()).toEqual(before);
    expect((await one("select count(*) as n from public.studio_welcome_emails where studio_id=$1", [studio])).n).toBe("0");
    expect(await choose(user, studio)).toEqual({ state: "already_paid" });
  });

  it("an owner of two studios pays for the one they chose", async () => {
    const { user, studio } = await studioWithOwner("chosen");
    const other = await seedStudio("other");
    await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Owner','two@example.test','owner',true)", [other.studioId, user]);
    const chosen = await choose(user, studio);
    expect(await pay(chosen.id, user)).toBe("bound_existing");
    expect((await attempt(chosen.id)).studio_id).toBe(studio);
    expect((await one("select count(*) as n from public.hone_signup_attempts where studio_id=$1", [other.studioId])).n).toBe("0");
  });

  it("only an active owner with a verified address can choose, for that studio only", async () => {
    const { user, studio, seeded } = await studioWithOwner("who");
    const stranger = await studioWithOwner("stranger");
    const { userId: member } = await seedMember(seeded, "member");
    await verifyAuthUser(member);
    for (const [who, where] of [[member, studio], [stranger.user, studio], [user, stranger.studio]]) {
      expect(await choose(who, where)).toEqual({ state: "ineligible" });
    }
    const chosen = await choose(user, studio, { token: "aaaaaaaa-0601-4000-8000-000000000001" });
    expect(await choose(stranger.user, stranger.studio, { token: chosen.request })).toEqual({ state: "ineligible" });
  });

  it("asks for the country only when the studio has none", async () => {
    const { user, studio } = await studioWithOwner("country", false);
    expect(await choose(user, studio)).toEqual({ state: "country_required" });
    const chosen = await choose(user, studio, { country: "US" });
    expect(chosen).toMatchObject({ state: "open", country: "US" });
    expect(await pay(chosen.id, user)).toBe("bound_existing");
    expect(await one("select payment_country, payment_currency from public.studio_payment_jurisdictions where studio_id=$1", [studio]))
      .toEqual({ payment_country: "US", payment_currency: "usd" });
    const known = await studioWithOwner("known");
    expect((await choose(known.user, known.studio, { country: "US" })).country).toBe("CA");
  });

  it.each([
    ["a second practitioner", "practitioner", "solo"], ["a front desk invitation", "receptionist", "solo"],
  ])("Solo is refused with %s, and nobody loses access", async (_what, role, plan) => {
    const { user, studio } = await studioWithOwner("team");
    await invite(studio, role);
    expect(await choose(user, studio, { plan })).toEqual({ state: "seat_limit" });
    expect((await choose(user, studio)).state).toBe("open");
  });

  it("a Checkout for something else is returned as it is and never becomes this one", async () => {
    const { user, studio, first } = await buyerWithStudio();
    expect(await choose(user, studio)).toMatchObject({ id: first.id, intent: "first", target: null });
    expect(await attempt(first.id)).toMatchObject({ intent: "first", target_studio_id: null });
    const mine = await studioWithOwner("reverse");
    const chosen = await choose(mine.user, mine.studio);
    expect(await another(mine.user)).toMatchObject({ id: chosen.id, intent: "existing" });
  });

  it("two owners cannot both pay: the second waits, and a payment that still arrives is held", async () => {
    const s = await studioWithOwner("owners");
    const partner = await secondOwner(s);
    const a = await choose(s.user, s.studio);
    expect(await choose(partner, s.studio)).toEqual({ state: "other_owner_paying" });
    const age = (tried: number) => adminQuery("update public.hone_signup_attempts set created_at=now()-interval '36 minutes', last_activity_at=now()-make_interval(mins=>$2) where id=$1", [a.id, tried]);
    // The first owner tried again after 30 minutes and has a new Checkout open.
    await age(6);
    expect(await choose(partner, s.studio)).toEqual({ state: "other_owner_paying" });
    await age(36);
    const b = await choose(partner, s.studio);
    expect(b.state).toBe("open");
    expect(await pay(b.id, partner)).toBe("bound_existing");
    expect(await pay(a.id, s.user)).toBe("held");
    expect(await attempt(a.id)).toMatchObject({ state: "open", studio_id: null, held_reason: "studio_unavailable" });
  });

  it("a payment that no longer fits is held, and the operator can only give it to the same studio or release it", async () => {
    const { user, studio, seeded } = await studioWithOwner("held");
    const other = await seedStudio("held-other");
    await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Owner','held@example.test','owner',true)", [other.studioId, user]);
    const chosen = await choose(user, studio, { plan: "solo" });
    const { practitionerId } = await seedMember(seeded, "late");
    expect(await pay(chosen.id, user, "solo")).toBe("held");
    expect((await attempt(chosen.id)).held_reason).toBe("seat_limit");
    expect(await heldPurchase(chosen.id)).toEqual({ reason: "seat_limit", intent: "existing", studio });
    expect(await choose(user, studio, { plan: "solo" })).toMatchObject({ id: chosen.id, held: true });
    const resolve = async (action: string, target: string | null) =>
      (await one("select public.resolve_held_hone_signup($1,$2,$3,'operator') as r", [chosen.id, action, target])).r;
    expect(await resolve("new_studio", null)).toBe("refused");
    expect(await resolve("bind", other.studioId)).toBe("refused");
    expect(await resolve("bind", studio)).toBe("refused");
    await adminQuery("update public.practitioners set active=false where id=$1", [practitionerId]);
    expect(await resolve("bind", studio)).toBe("bound_existing");
    expect(await attempt(chosen.id)).toMatchObject({ state: "paid", studio_id: studio });
    expect(await heldPurchase(chosen.id)).toBeNull();
  });

  it("somebody who is no longer an owner cannot pay for the studio", async () => {
    const s = await studioWithOwner("left");
    await secondOwner(s);
    const chosen = await choose(s.user, s.studio);
    await adminQuery("update public.practitioners set active=false where user_id=$1", [s.user]);
    expect(await pay(chosen.id, s.user)).toBe("held");
    expect((await attempt(chosen.id)).held_reason).toBe("studio_unavailable");
  });

  it("the owner keeps an invitation from another studio, which a first purchase withdraws", async () => {
    const { user, studio } = await studioWithOwner("invited");
    const host = await seedStudio("host");
    const { email } = await one("select email from auth.users where id=$1", [user]);
    await invite(host.studioId, "practitioner", email);
    const chosen = await choose(user, studio);
    expect(await pay(chosen.id, user)).toBe("bound_existing");
    expect((await one("select status from public.pending_invitations where studio_id=$1", [host.studioId])).status).toBe("pending");
  });

  it.each(["claim_hone_studio_plan(uuid,uuid,text,uuid,text,text)", "use_hone_checkout_for_another_studio(uuid,uuid,uuid)", "hone_held_purchase(uuid)"])("only the server may call %s", async (name) => {
    const rights = await one(`select has_function_privilege('anon',f,'execute') a, has_function_privilege('authenticated',f,'execute') u,
      has_function_privilege('service_role',f,'execute') s from (select $1::regprocedure::oid as f) x`, ["public." + name]);
    expect(rights).toEqual({ a: false, u: false, s: true });
  });
});

describe("0601, the way back", () => {
  const file = (path: string) => readFileSync("supabase/" + path, "utf8");
  it("stops while a studio chose a plan through it, else restores the earlier bodies, and applying again gives these", async () => {
    const names = ["apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)", "resolve_held_hone_signup(uuid,text,uuid,text)"];
    const bodies = async () => (await one("select array_agg(md5(p.prosrc) order by p.proname) as m from pg_proc p where p.oid=any(select ('public.'||n)::regprocedure::oid from unnest($1::text[]) n)", [names])).m as string[];
    const { user, studio } = await studioWithOwner("back");
    await choose(user, studio);
    await adminQuery(file("rollbacks/0658_front_desk_at_payment.down.sql"));
    await adminQuery(file("rollbacks/0603_late_payment_agreement.down.sql"));
    // Without its own begin and commit, so that the refusal leaves no open transaction behind.
    await expect(adminQuery(file("rollbacks/0601_plan_for_an_existing_studio.down.sql").replace(/^(begin|commit);$/gm, ""))).rejects.toThrow(/chose a plan/);
    await adminQuery("delete from public.hone_signup_attempts where intent='existing'");
    const now = await bodies();
    await adminQuery(file("rollbacks/0601_plan_for_an_existing_studio.down.sql"));
    const before = await bodies();
    expect(before.every((m, i) => m !== now[i])).toBe(true);
    await adminQuery(file("migrations/0601_plan_for_an_existing_studio.sql"));
    expect(await bodies()).toEqual(now);
    await adminQuery(file("migrations/0603_late_payment_agreement.sql"));
    await adminQuery(file("migrations/0658_front_desk_at_payment.sql"));
  });
});
