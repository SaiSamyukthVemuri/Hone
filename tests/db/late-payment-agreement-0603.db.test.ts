// 0603: a payment that arrives after Hone made and offered a studio to the same person is held, and never goes to that studio
// while its agreement gives free access.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { accept, agreements, create, created, day, details, mail, OPERATOR, person, terms, type Terms } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];

/** A Checkout older than the 35 minutes that 0599 waits, whose payment has not been told to Hone yet. */
async function lateBuyer(plan: "solo" | "studio" = "studio") {
  const d = details();
  const email = String(d.owner_email);
  const user = await person(email);
  const { id } = (await one("select public.claim_hone_signup($1,$2,'First studio','Test owner','CA') as a", [user, plan])).a;
  await adminQuery("update public.hone_signup_attempts set last_activity_at=now()-interval '36 minutes' where id=$1", [id]);
  const n = randomUUID();
  const pay = async (event = "evt_" + n) => (await one("select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,'initial_paid',now()) as r",
    [event, id, user, plan, "cus_" + n, "sub_" + n, "in_" + n])).r as string;
  const resolve = async (action: string, studio: string | null = null) =>
    (await one("select public.resolve_held_hone_signup($1,$2,$3,'operator-test') as r", [id, action, studio])).r as string;
  const row = () => one("select state, studio_id, held_at is not null as held, held_reason, held_resolution, customer_id, subscription_id from public.hone_signup_attempts where id=$1", [id]);
  const receipts = async () => (await one("select count(*)::int as n from public.hone_subscription_notices where attempt_id=$1 and kind='receipt'", [id])).n as number;
  return { d, email, user, id, n, pay, resolve, row, receipts };
}
type Buyer = Awaited<ReturnType<typeof lateBuyer>>;
/** Hone asks its operator to confirm a studio for somebody with an unfinished purchase; here the operator did. */
const offered = (b: Buyer, over: Terms = {}) => created(b.d, { terms: terms(over), second: true });
const freeUntil = async () => ({ arrangement: "free_until", free_through: await day(30) });
const untouched = async (studio: string) => ({
  agreements: (await agreements(studio)).map((a) => [a.version, a.state]),
  paid: (await one("select public.hone_studio_pays($1) as p", [studio])).p,
  desk: (await one("select public.front_desk_seat_limit($1) as n", [studio])).n,
});

/** Lets time pass; the guards are off for these statements, which no app role can do. */
async function freeTimeIsOver(studio: string) {
  await adminQuery("alter table public.hone_studio_agreements disable trigger hone_studio_agreements_guard");
  try {
    await adminQuery("update public.hone_studio_agreements set free_ends_at=now()-interval '1 minute' where studio_id=$1", [studio]);
  } finally {
    await adminQuery("alter table public.hone_studio_agreements enable trigger hone_studio_agreements_guard");
  }
}
async function complimentaryEnds(studio: string, email: string, daysAgo: number) {
  const r = (await one("select public.start_access_ending($1,$2,$3,'The pilot is over',$4,$5) as r", [studio, await day(100), mail(email), ...op])).r;
  expect(r.status).toBe("queued");
  await adminQuery("update public.hone_studio_messages set state='sent', settled_at=now()-interval '200 days' where id=$1", [r.message_id]);
  await adminQuery("alter table public.hone_access_endings disable trigger hone_access_endings_guard");
  try {
    await adminQuery("update public.hone_access_endings set ends_at=now()-make_interval(days=>$2) where id=$1", [r.ending_id, daysAgo]);
  } finally {
    await adminQuery("alter table public.hone_access_endings enable trigger hone_access_endings_guard");
  }
}

describe("a late payment and a studio that Hone offered", () => {
  it.each([["complimentary", {}], ["free until a day", null]] as const)("is held while the invitation is open, %s", async (_name, over) => {
    const b = await lateBuyer();
    const s = await offered(b, over ?? await freeUntil());
    const before = await untouched(s.studio);
    expect(await b.pay()).toBe("held");
    expect(await b.row()).toMatchObject({ state: "open", studio_id: null, held: true, held_reason: "studio_has_agreement", customer_id: "cus_" + b.n, subscription_id: "sub_" + b.n });
    expect(await untouched(s.studio)).toEqual(before);
    expect(before.paid).toBe(false);
    expect(await b.receipts()).toBe(0);
    expect((await accept(b.user, s.agreement)).status).toBe("accepted");
  });

  it.each([["complimentary", {}], ["free until a day", null], ["internal", { arrangement: "internal" }], ["grandfathered", { arrangement: "grandfathered" }]] as const)(
    "is held after the owner accepted, %s", async (_name, over) => {
      const b = await lateBuyer();
      const s = await offered(b, over ?? await freeUntil());
      expect((await accept(b.user, s.agreement)).status).toBe("accepted");
      const before = await untouched(s.studio);
      expect(await b.pay()).toBe("held");
      expect((await b.row()).held_reason).toBe("studio_has_agreement");
      expect(await untouched(s.studio)).toEqual(before);
    });

  it("the same message again, and another one, change nothing", async () => {
    const b = await lateBuyer();
    const s = await offered(b);
    expect(await b.pay()).toBe("held");
    const held = await b.row();
    expect(await b.pay()).toBe("duplicate");
    expect(await b.pay("evt_" + randomUUID())).toBe("held");
    expect(await b.row()).toEqual(held);
    expect((await untouched(s.studio)).paid).toBe(false);
  });

  it("goes to the studio once its free time is over", async () => {
    const b = await lateBuyer();
    const s = await offered(b, await freeUntil());
    await accept(b.user, s.agreement);
    await freeTimeIsOver(s.studio);
    expect(await b.pay()).toBe("bound_existing");
    expect(await b.row()).toMatchObject({ state: "paid", studio_id: s.studio, held: false });
  });

  it("goes to the studio once its complimentary access ended after a notice, and not a day before", async () => {
    const early = await lateBuyer();
    const e = await offered(early);
    await accept(early.user, e.agreement);
    await complimentaryEnds(e.studio, early.email, -1);
    expect(await early.pay()).toBe("held");
    const b = await lateBuyer();
    const s = await offered(b);
    await accept(b.user, s.agreement);
    await complimentaryEnds(s.studio, b.email, 0);
    expect(await b.pay()).toBe("bound_existing");
    expect((await b.row()).studio_id).toBe(s.studio);
  });

  it("a studio without an agreement gets the payment as before", async () => {
    const b = await lateBuyer();
    const studio = (await one("insert into public.studios(name,owner_email,slug) values('Older studio',$1,$2) returning id", [b.email, "older-" + randomUUID()])).id;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'owner',true)", [studio, b.email]);
    expect(await b.pay()).toBe("bound_existing");
    expect((await b.row()).studio_id).toBe(studio);
  });

  it("without a studio from Hone the payment opens one as before", async () => {
    const b = await lateBuyer();
    expect(await b.pay()).toBe("provisioned");
  });
});

describe("the operator's answer to such a purchase", () => {
  async function held(over?: Terms) {
    const b = await lateBuyer();
    const s = await offered(b, over ?? await freeUntil());
    await accept(b.user, s.agreement);
    expect(await b.pay()).toBe("held");
    return { b, s };
  }

  it("bind is refused while the free access lasts", async () => {
    const { b, s } = await held();
    const before = [await b.row(), await untouched(s.studio)];
    expect(await b.resolve("bind", s.studio)).toBe("refused");
    expect([await b.row(), await untouched(s.studio)]).toEqual(before);
  });

  it("bind after the free access ended attaches it once, also when Stripe repeats its message", async () => {
    const { b, s } = await held();
    await freeTimeIsOver(s.studio);
    expect(await b.pay("evt_" + randomUUID())).toBe("held");
    expect(await b.resolve("bind", s.studio)).toBe("bound_existing");
    const paid = await b.row();
    expect(paid).toMatchObject({ state: "paid", studio_id: s.studio, held: false, held_reason: null, held_resolution: "bind", subscription_id: "sub_" + b.n });
    expect((await untouched(s.studio)).paid).toBe(true);
    expect(await b.pay()).toBe("duplicate");
    expect(await b.pay("evt_" + randomUUID())).toBe("already_provisioned");
    expect(await b.resolve("bind", s.studio)).toBe("refused");
    expect(await b.row()).toEqual(paid);
    expect(await b.receipts()).toBe(1);
    expect((await one("select count(*)::int as n from public.studios where lower(owner_email)=lower($1)", [b.email])).n).toBe(1);
  });

  it("a new studio takes the purchase and the offered one keeps its agreement", async () => {
    const { b, s } = await held();
    expect(await b.resolve("new_studio")).toBe("provisioned");
    const paid = await b.row();
    expect(paid.state).toBe("paid");
    expect(paid.studio_id).not.toBe(s.studio);
    expect(await untouched(s.studio)).toMatchObject({ paid: false, agreements: [[1, "accepted"]] });
  });

  it("release closes the purchase and leaves the studio alone", async () => {
    const { b, s } = await held();
    const before = await untouched(s.studio);
    expect(await b.resolve("release")).toBe("released");
    expect(await b.row()).toMatchObject({ state: "expired", studio_id: null, held: false });
    expect(await untouched(s.studio)).toEqual(before);
    expect(await b.pay("evt_" + randomUUID())).toBe("refused");
  });
});

/** The owner's own choice in Settings of a plan for this studio (0601). */
async function choosesPlan(user: string, studio: string, plan = "studio") {
  const claim = async () => (await one("select public.claim_hone_studio_plan($1,$2,$3,gen_random_uuid(),'Test owner','CA') as a", [user, studio, plan])).a;
  const a = await claim();
  const n = randomUUID();
  const pay = async (event = "evt_" + n) => (await one("select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,'initial_paid',now()) as r",
    [event, a.id, user, plan, "cus_" + n, "sub_" + n, "in_" + n])).r as string;
  const resolve = async (action: string, to: string | null = null) => (await one("select public.resolve_held_hone_signup($1,$2,$3,'operator-test') as r", [a.id, action, to])).r as string;
  const row = () => one("select state, intent, studio_id, target_studio_id, held_at is not null as held, held_reason from public.hone_signup_attempts where id=$1", [a.id]);
  return { a, claim, pay, resolve, row };
}
async function ownerWith(over: Terms) {
  const d = details();
  const s = await created(d, { terms: terms(over) });
  const user = await person(String(d.owner_email));
  expect((await accept(user, s.agreement)).status).toBe("accepted");
  return { user, studio: s.studio, email: String(d.owner_email) };
}

describe("an owner with free access who chooses a plan for that studio", () => {
  it.each([["complimentary", {}], ["free until a day", null], ["grandfathered", { arrangement: "grandfathered" }]] as const)(
    "pays for it at once, because they chose it, and once: %s", async (_name, over) => {
      const o = await ownerWith(over ?? await freeUntil());
      const p = await choosesPlan(o.user, o.studio);
      expect(p.a).toMatchObject({ state: "open", intent: "existing", target: o.studio, held: false });
      expect(await p.pay()).toBe("bound_existing");
      expect(await p.row()).toMatchObject({ state: "paid", studio_id: o.studio, held: false, held_reason: null });
      expect(await p.pay()).toBe("duplicate");
      expect(await p.pay("evt_" + randomUUID())).toBe("already_provisioned");
      expect(await untouched(o.studio)).toMatchObject({ paid: true, agreements: [[1, "accepted"]] });
      expect((await p.claim()).state).toBe("already_paid");
    });

  it.each(["free time", "complimentary access"])("pays for it by themselves after their %s ended", async (what) => {
    const o = await ownerWith(what === "free time" ? await freeUntil() : {});
    if (what === "free time") await freeTimeIsOver(o.studio);
    else await complimentaryEnds(o.studio, o.email, 0);
    const p = await choosesPlan(o.user, o.studio);
    expect(await p.pay()).toBe("bound_existing");
    expect((await untouched(o.studio)).paid).toBe(true);
  });

  it("is still held when the team is too big, and then goes to that studio only, also while the access is free", async () => {
    const o = await ownerWith({});
    const p = await choosesPlan(o.user, o.studio, "solo");
    const invited = async (n: number) => { for (let i = 0; i < n; i++) await adminQuery("insert into public.pending_invitations(studio_id,email,role,status) values($1,$2,'practitioner','pending')", [o.studio, randomUUID() + "@example.test"]); };
    await invited(1);
    expect(await p.pay()).toBe("held");
    expect(await p.row()).toMatchObject({ studio_id: null, target_studio_id: o.studio, held_reason: "seat_limit" });
    expect(await p.resolve("bind", o.studio)).toBe("refused");
    await adminQuery("delete from public.pending_invitations where studio_id=$1 and role='practitioner'", [o.studio]);
    const other = await ownerWith({});
    expect(await p.resolve("bind", other.studio)).toBe("refused");
    expect(await p.resolve("new_studio")).toBe("refused");
    expect(await p.resolve("bind", o.studio)).toBe("bound_existing");
    expect(await p.row()).toMatchObject({ state: "paid", studio_id: o.studio });
    expect((await untouched(other.studio)).paid).toBe(false);
  });

  it("their late payment for something else stays held and is not turned into this choice", async () => {
    const b = await lateBuyer();
    const s = await offered(b);
    await accept(b.user, s.agreement);
    expect(await b.pay()).toBe("held");
    const p = await choosesPlan(b.user, s.studio);
    expect(p.a).toMatchObject({ id: b.id, intent: "first", target: null, held: true });
    expect(await b.row()).toMatchObject({ held: true, held_reason: "studio_has_agreement" });
    expect((await untouched(s.studio)).paid).toBe(false);
  });
});

it("Hone offers the studio at the moment the payment arrives: held or a studio of its own, never the offered one", async () => {
  for (let i = 0; i < 8; i++) {
    const b = await lateBuyer();
    const [offer, paid] = await Promise.all([create(b.d, { second: true }), b.pay()]);
    expect(offer.status).toBe("created");
    const row = await b.row();
    if (paid === "held") expect(row).toMatchObject({ studio_id: null, held_reason: "studio_has_agreement" });
    else expect(paid).toBe("provisioned");
    expect(row.studio_id).not.toBe(offer.studio_id);
    expect((await untouched(offer.studio_id)).paid).toBe(false);
  }
});

it("the way back restores the earlier answer and keeps held purchases, and applying again gives this one", async () => {
  const body = async () => (await one("select md5(prosrc) as m, proacl::text as a, proowner::regrole::text as o from pg_proc where oid='public.hone_paid_attempt_blocker(text,uuid,text)'::regprocedure"));
  const run = (file: string) => adminQuery(readFileSync("supabase/" + file, "utf8"));
  const refused = async (file: string, says: RegExp) => { await expect(run(file)).rejects.toThrow(says); await adminQuery("rollback"); };
  const b = await lateBuyer();
  const s = await offered(b);
  expect(await b.pay()).toBe("held");
  await run("rollbacks/0658_front_desk_at_payment.down.sql");
  const now = await body();
  await run("rollbacks/0603_late_payment_agreement.down.sql");
  try {
    expect((await body()).m).not.toBe(now.m);
    expect(await b.row()).toMatchObject({ held: true, held_reason: "studio_has_agreement" });
    await refused("rollbacks/0603_late_payment_agreement.down.sql", /0603 rollback/);
    const old = await lateBuyer();
    const o = await offered(old);
    expect(await old.pay()).toBe("bound_existing");
    expect((await old.row()).studio_id).toBe(o.studio);
  } finally {
    await run("migrations/0603_late_payment_agreement.sql");
  }
  expect(await body()).toEqual(now);
  await refused("migrations/0603_late_payment_agreement.sql", /0603 needs/);
  await refused("rollbacks/0601_plan_for_an_existing_studio.down.sql", /take 0603 back first/);
  await run("migrations/0658_front_desk_at_payment.sql");
  expect(await b.resolve("bind", s.studio)).toBe("refused");
});
