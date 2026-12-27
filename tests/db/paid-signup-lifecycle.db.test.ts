// HON-87 gap map (#1878): the paid-signup lifecycle a new US owner walks
// through, at the database: choose a plan once, abandon or cancel Checkout,
// retry, pay, and end with exactly one studio. paid-studio-signup.db.test.ts
// proves each command alone; this file proves the SEQUENCE, and that a person
// the operator already invited, or who already works in a studio, can never
// start a purchase.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

const applySql =
  "select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9) as result";

async function newUser() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery(
    "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
    [user, email],
  );
  await verifyAuthUser(user);
  return { user, email };
}

const claim = async (user: string, plan: "solo" | "studio") =>
  (
    await adminQuery(
      "select public.claim_hone_signup($1,$2,'Test studio','Test owner','US') as a",
      [user, plan],
    )
  ).rows[0].a as { id?: string; state: string; plan?: string };

const pay = async (attempt: string, user: string, plan: "solo" | "studio") => {
  const n = randomUUID();
  return (
    await adminQuery(applySql, [
      "evt_" + n, attempt, user, plan, "cus_" + n, "sub_" + n, "in_" + n,
      "initial_paid", new Date().toISOString(),
    ])
  ).rows[0].result as string;
};

const ownedStudios = async (user: string) =>
  (
    await adminQuery(
      "select p.studio_id, p.role, s.owner_email from public.practitioners p join public.studios s on s.id=p.studio_id where p.user_id=$1",
      [user],
    )
  ).rows;

describe("paid signup lifecycle", () => {
  it("a signed-in owner returning to the plan step keeps the plan chosen first, until the attempt ends", async () => {
    const { user } = await newUser();
    const first = await claim(user, "solo");
    expect(first).toMatchObject({ state: "open", plan: "solo" });
    const again = await claim(user, "studio");
    expect(again.id).toBe(first.id);
    expect(again.plan).toBe("solo");
    expect((await adminQuery("select count(*)::int as n from public.hone_signup_attempts where user_id=$1", [user])).rows[0].n).toBe(1);
  });

  it("cancel Checkout, retry on the other plan, pay: ONE studio on the retried plan, and the cancelled attempt can never provision", async () => {
    const { user, email } = await newUser();
    const a1 = await claim(user, "solo");
    expect((await adminQuery("select public.claim_hone_checkout_generation($1,$2) as g", [a1.id, user])).rows[0].g).toBe(1);
    const session = "cs_test_" + randomUUID();
    expect((await adminQuery("select public.bind_hone_checkout($1,$2,$3,'https://checkout.example.test/x') as b", [a1.id, user, session])).rows[0].b).toBe(true);
    // The owner presses Back on Checkout and the session lapses; Stripe reports it expired.
    expect((await adminQuery("select public.expire_hone_checkout($1,$2,$3) as e", [a1.id, user, session])).rows[0].e).toBe(true);
    // Retry: a fresh attempt, and this time the plan the owner now picks.
    const a2 = await claim(user, "studio");
    expect(a2.id).not.toBe(a1.id);
    expect(a2).toMatchObject({ state: "open", plan: "studio" });
    // A late invoice against the cancelled attempt grants nothing.
    expect(await pay(a1.id!, user, "solo")).toBe("refused");
    expect(await ownedStudios(user)).toHaveLength(0);
    // The retried purchase provisions exactly one studio, owned by this person, on Studio.
    expect(await pay(a2.id!, user, "studio")).toBe("provisioned");
    const owned = await ownedStudios(user);
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({ role: "owner", owner_email: email });
    const row = (await adminQuery("select plan,state,studio_id from public.hone_signup_attempts where id=$1", [a2.id])).rows[0];
    expect(row).toMatchObject({ plan: "studio", state: "paid", studio_id: owned[0].studio_id });
    // And a further claim, now that they own a studio, is refused.
    expect((await claim(user, "solo")).state).toBe("ineligible");
  });

  it("an open Solo attempt refuses a first invoice for Studio", async () => {
    const { user } = await newUser();
    const a = await claim(user, "solo");
    expect(await pay(a.id!, user, "studio")).toBe("refused");
    expect(await ownedStudios(user)).toHaveLength(0);
  });

  it("an owner the operator already invited cannot start a purchase (mixed-case email)", async () => {
    const { user, email } = await newUser();
    const studio = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin studio',$1,$2) returning id", [email, "s-" + randomUUID()])).rows[0].id;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,display_name,operator_origin) values($1,$2,'owner','Test owner',true)", [studio, email.toUpperCase()]);
    expect((await claim(user, "solo")).state).toBe("ineligible");
    expect((await adminQuery("select count(*)::int as n from public.hone_signup_attempts where user_id=$1", [user])).rows[0].n).toBe(0);
  });

  it("a person who already works in a studio cannot start a purchase", async () => {
    const { user, email } = await newUser();
    const studio = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin studio',$1,$2) returning id", [email, "s-" + randomUUID()])).rows[0].id;
    await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Test owner',$3,'owner',true)", [studio, user, email]);
    expect((await claim(user, "studio")).state).toBe("ineligible");
  });

  it("an unverified account cannot start a purchase", async () => {
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email) values($1,$2)", [user, user + "@example.test"]);
    expect((await claim(user, "solo")).state).toBe("ineligible");
  });
});
