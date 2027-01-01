// HON-89 (Sam, 7 Dec): migration 0444, proved at the database. Source contract: tests/migrations/paid-signup-country-0444.test.ts.
// A self-serve studio's payment country and client currency are the owner's answer at checkout: Canada gives CA/cad, the
// United States gives US/usd. The answer is required, stored on the purchase, kept by "another studio", replays and the
// operator's resolution, and a studio the operator made while Checkout was open is paid for only when its jurisdiction
// matches the answer or is unset; otherwise the purchase is held. Every owner is @example.test.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

type Plan = "solo" | "studio";
type Country = "CA" | "US";
const applySql = "select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,$8,now()) as result";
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
const claim = async (user: string, plan: Plan, country: string | null) =>
  (await adminQuery("select public.claim_hone_signup($1,$2,'Country studio','Test owner',$3) as a", [user, plan, country])).rows[0].a;
const claimAnother = async (user: string, plan: Plan, token: string, country: string | null) =>
  (await adminQuery("select public.claim_hone_another_studio($1,$2,$3,'Another studio','Test owner',$4) as a", [user, plan, token, country])).rows[0].a;
const pay = async (attempt: string, user: string, plan: Plan, b = ids(), event = b.event) =>
  (await adminQuery(applySql, [event, attempt, user, plan, b.customer, b.subscription, b.invoice, "initial_paid"])).rows[0].result as string;
const row = async (attempt: string) =>
  (await adminQuery("select studio_id, payment_country, held_at, held_reason, state from public.hone_signup_attempts where id=$1", [attempt])).rows[0];
const jurisdiction = async (studio: string) =>
  (await adminQuery("select payment_country, payment_currency from public.studio_payment_jurisdictions where studio_id=$1", [studio])).rows[0] as
    | { payment_country: string; payment_currency: string }
    | undefined;
const attempts = async (user: string) =>
  (await adminQuery("select count(*)::int n from public.hone_signup_attempts where user_id=$1", [user])).rows[0].n as number;

async function paidStudio(country: Country, plan: Plan = "solo") {
  const o = await authUser();
  const a = await claim(o.user, plan, country);
  expect(a).toMatchObject({ state: "open", country });
  const b = ids();
  expect(await pay(a.id, o.user, plan, b)).toBe("provisioned");
  const r = await row(a.id);
  return { ...o, attempt: a.id as string, studio: r.studio_id as string, billing: b };
}

// A client charge on the studio, through the existing charge table and its jurisdiction triggers (0214's J4).
let slot = 0;
async function charge(studio: string, owner: string, currency: string, account: string) {
  slot += 1;
  const practitioner = (await adminQuery("select id from public.practitioners where studio_id=$1 and user_id=$2", [studio, owner])).rows[0].id;
  const client = randomUUID();
  await adminQuery("insert into public.clients(id,studio_id,name) values($1,$2,'Synthetic client')", [client, studio]);
  const ends = new Date(Date.now() - slot * 3 * 3_600_000);
  const appt = (await adminQuery(
    `insert into public.appointments(studio_id,practitioner_id,client_id,starts_at,ends_at,duration_minutes,status)
     values($1,$2,$3,$4,$5,60,'completed') returning id`,
    [studio, practitioner, client, new Date(ends.getTime() - 3_600_000).toISOString(), ends.toISOString()],
  )).rows[0].id;
  return adminQuery(
    `insert into public.payment_charge_attempts(studio_id,charge_reason,client_id,appointment_id,created_by_practitioner_id,
       amount_cents,currency,status,stripe_livemode,stripe_account_id)
     values($1,'no_show_fee',$2,$3,$4,5000,$5,'ready',false,$6) returning id`,
    [studio, client, appt, practitioner, currency, account],
  );
}
async function bindAccount(studio: string, country: Country) {
  const account = "acct_test_" + randomUUID().slice(0, 12);
  await adminQuery(
    `insert into public.studio_payment_settings(studio_id,stripe_account_id,stripe_account_status,stripe_charges_enabled,
       stripe_payouts_enabled,stripe_livemode,stripe_account_country) values($1,$2,'enabled',true,true,false,$3)`,
    [studio, account, country],
  );
  return account;
}
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected the charge to be refused");
};

// An operator-made studio this owner is invited to own, created while their Checkout was open (0424's binding).
async function operatorStudio(email: string, jurisdictionOf: Country | null) {
  const studio = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Operator studio',$1,$2) returning id", [email, "s-" + randomUUID()])).rows[0].id as string;
  if (jurisdictionOf) {
    const r = await adminQuery("select * from public.set_studio_payment_jurisdiction($1,$2,$3,'operator:test','Owner confirmed',false,'fixture:operator')",
      [studio, jurisdictionOf, jurisdictionOf === "CA" ? "cad" : "usd"]);
    expect(r.rows[0].out_result).toBe("initialized");
  }
  await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'owner',true)", [studio, email]);
  return studio;
}

describe("0444: the studio's country is the owner's answer", () => {
  it("a Canadian purchase creates a CA/cad studio whose client charges are in CAD, never USD", async () => {
    const s = await paidStudio("CA");
    expect(await jurisdiction(s.studio)).toEqual({ payment_country: "CA", payment_currency: "cad" });
    const account = await bindAccount(s.studio, "CA");
    await expect(charge(s.studio, s.user, "cad", account)).resolves.toBeTruthy();
    expect(await refusal(charge(s.studio, s.user, "usd", account))).toMatch(/payment_currency_mismatch/);
  });

  it("a United States purchase creates a US/usd studio whose client charges are in USD, never CAD", async () => {
    const s = await paidStudio("US", "studio");
    expect(await jurisdiction(s.studio)).toEqual({ payment_country: "US", payment_currency: "usd" });
    const account = await bindAccount(s.studio, "US");
    await expect(charge(s.studio, s.user, "usd", account)).resolves.toBeTruthy();
    expect(await refusal(charge(s.studio, s.user, "cad", account))).toMatch(/payment_currency_mismatch/);
  });

  it.each([["no answer", null], ["an empty answer", ""], ["an unsupported country", "GB"], ["a lower-case code", "ca"]])(
    "%s is refused and no purchase is recorded, on both paths",
    async (_label, country) => {
      const o = await authUser();
      expect(await claim(o.user, "solo", country)).toEqual({ state: "country_required" });
      expect(await attempts(o.user)).toBe(0);
      const owner = await paidStudio("US");
      expect(await claimAnother(owner.user, "solo", randomUUID(), country)).toEqual({ state: "country_required" });
      expect(await attempts(owner.user)).toBe(1);
    },
  );

  it("the purchase table itself refuses a purchase without a supported country", async () => {
    const o = await authUser();
    await expect(adminQuery(
      "insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email) values($1,'solo','S','O',$2)", [o.user, o.email],
    )).rejects.toMatchObject({ code: "23502" });
    await expect(adminQuery(
      "insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,payment_country) values($1,'solo','S','O',$2,'GB')", [o.user, o.email],
    )).rejects.toMatchObject({ code: "23514" });
  });

  it("an open purchase keeps its first answer: a second claim with the other country returns it unchanged", async () => {
    const o = await authUser();
    const a = await claim(o.user, "solo", "CA");
    const again = await claim(o.user, "solo", "US");
    expect(again).toMatchObject({ id: a.id, country: "CA" });
    expect((await row(a.id)).payment_country).toBe("CA");
    expect(await pay(a.id, o.user, "solo")).toBe("provisioned");
    expect(await jurisdiction((await row(a.id)).studio_id)).toEqual({ payment_country: "CA", payment_currency: "cad" });
  });

  it("a webhook replay and a second event keep the studio and its country", async () => {
    const s = await paidStudio("CA");
    expect(await pay(s.attempt, s.user, "solo", s.billing)).toBe("duplicate");
    expect(await pay(s.attempt, s.user, "solo", s.billing, "evt_" + randomUUID())).toBe("already_provisioned");
    expect((await row(s.attempt)).studio_id).toBe(s.studio);
    expect(await jurisdiction(s.studio)).toEqual({ payment_country: "CA", payment_currency: "cad" });
  });

  it("another studio gets its own answer, independently of the owner's first studio", async () => {
    const s = await paidStudio("US");
    const token = randomUUID();
    const a = await claimAnother(s.user, "studio", token, "CA");
    expect(a).toMatchObject({ state: "open", intent: "another", country: "CA" });
    // The same request token with another answer (a resubmitted tab) returns the same purchase and its first answer.
    expect(await claimAnother(s.user, "studio", token, "US")).toMatchObject({ id: a.id, country: "CA" });
    const b = ids();
    expect(await pay(a.id, s.user, "studio", b)).toBe("provisioned");
    expect(await pay(a.id, s.user, "studio", b)).toBe("duplicate");
    const second = (await row(a.id)).studio_id;
    expect(second).not.toBe(s.studio);
    expect(await jurisdiction(second)).toEqual({ payment_country: "CA", payment_currency: "cad" });
    expect(await jurisdiction(s.studio)).toEqual({ payment_country: "US", payment_currency: "usd" });
  });
});

describe("expired operator invitation does not control paid signup", () => {
  it("a still-pending expired operator invitation does not prevent an eligible owner from claiming a purchase", async () => {
    const o = await authUser();
    const studio = await operatorStudio(o.email, null);
    expect(await claim(o.user, "solo", "CA")).toEqual({ state: "ineligible" });
    await adminQuery("update public.pending_invitations set expires_at = now() - interval '1 minute' where studio_id=$1", [studio]);
    expect(await claim(o.user, "solo", null)).toEqual({ state: "country_required" });
    expect(await claim(o.user, "solo", "CA")).toMatchObject({ state: "open", country: "CA" });
    expect((await adminQuery("select status, operator_origin from public.pending_invitations where studio_id=$1", [studio])).rows)
      .toEqual([{ status: "pending", operator_origin: true }]);
  });

  it("a checkout already open when an operator invitation expired provisions a new studio without accepting that invitation", async () => {
    const o = await authUser();
    const a = await claim(o.user, "solo", "CA");
    const studio = await operatorStudio(o.email, "CA");
    await adminQuery("update public.pending_invitations set expires_at = now() - interval '1 minute' where studio_id=$1", [studio]);
    expect(await pay(a.id, o.user, "solo")).toBe("provisioned");
    const paid = await row(a.id);
    expect(paid).toMatchObject({ state: "paid", held_at: null, payment_country: "CA" });
    expect(paid.studio_id).not.toBe(studio);
    expect(await jurisdiction(paid.studio_id)).toEqual({ payment_country: "CA", payment_currency: "cad" });
    expect((await adminQuery("select status, operator_origin from public.pending_invitations where studio_id=$1", [studio])).rows)
      .toEqual([{ status: "pending", operator_origin: true }]);
  });
});

describe("0444: Checkout open while the operator made the studio", () => {
  it.each([
    ["CA", "CA"],
    ["US", "US"],
    ["CA", null],
    ["US", null],
  ] as const)("a %s buyer binds to an operator studio set to %s, and the studio ends in the buyer's country", async (buyer, operator) => {
    const o = await authUser();
    const a = await claim(o.user, "solo", buyer);
    const studio = await operatorStudio(o.email, operator);
    expect(await pay(a.id, o.user, "solo")).toBe("bound_existing");
    expect((await row(a.id)).studio_id).toBe(studio);
    expect(await jurisdiction(studio)).toEqual({ payment_country: buyer, payment_currency: buyer === "CA" ? "cad" : "usd" });
  });

  it.each([["US", "CA"], ["CA", "US"]] as const)(
    "a %s buyer and an operator studio set to %s: the purchase is held, replays keep it held, and the operator cannot bind it there",
    async (buyer, operator) => {
      const o = await authUser();
      const a = await claim(o.user, "solo", buyer);
      const studio = await operatorStudio(o.email, operator);
      const b = ids();
      expect(await pay(a.id, o.user, "solo", b)).toBe("held");
      expect(await row(a.id)).toMatchObject({ studio_id: null, held_reason: "studio_currency", state: "open" });
      expect(await pay(a.id, o.user, "solo", b)).toBe("duplicate");
      expect(await pay(a.id, o.user, "solo", b, "evt_" + randomUUID())).toBe("held");
      expect((await adminQuery("select public.resolve_held_hone_signup($1,'bind',$2,'operator:test') as r", [a.id, studio])).rows[0].r).toBe("refused");
      expect(await jurisdiction(studio)).toEqual({ payment_country: operator, payment_currency: operator === "CA" ? "cad" : "usd" });
      // The operator's deliberate new studio uses the buyer's answer.
      expect((await adminQuery("select public.resolve_held_hone_signup($1,'new_studio',null,'operator:test') as r", [a.id])).rows[0].r).toBe("provisioned");
      const made = (await row(a.id)).studio_id;
      expect(made).not.toBe(studio);
      expect(await jurisdiction(made)).toEqual({ payment_country: buyer, payment_currency: buyer === "CA" ? "cad" : "usd" });
    },
  );
});

// 0444 is written on top of 0437 (AUD1878-06): only the operator's invitation (operator_origin) blocks a claim or holds a
// first payment, so a studio team's invitation stops neither, in either country. The 0437 suite proves the rest on this chain.
describe("0444 on 0437: a studio team's pending invitation stops no purchase, in either country", () => {
  async function teamInvitation(email: string) {
    const team = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Team studio',$1,$2) returning id",
      [randomUUID() + "@example.test", "s-" + randomUUID()])).rows[0].id as string;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role) values($1,$2,'practitioner')", [team, email]);
    return team;
  }

  it.each(["CA", "US"] as const)("a %s buyer invited by a team claims, pays, and gets a NEW studio in that country", async (country) => {
    const o = await authUser();
    const team = await teamInvitation(o.email);
    const a = await claim(o.user, "solo", country);
    expect(a).toMatchObject({ state: "open", country });
    expect(await pay(a.id, o.user, "solo")).toBe("provisioned");
    const r = await row(a.id);
    expect(r).toMatchObject({ state: "paid", held_at: null });
    expect(r.studio_id).not.toBe(team);
    expect(await jurisdiction(r.studio_id)).toEqual({ payment_country: country, payment_currency: country === "CA" ? "cad" : "usd" });
  });

  it("CONTROL: the operator's owner invitation still makes a claim ineligible", async () => {
    const o = await authUser();
    await operatorStudio(o.email, null);
    expect((await claim(o.user, "solo", "CA")).state).toBe("ineligible");
  });
});
