// 0633: an offer with a price, for a new studio and for one that already has an owner. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedMember, seedStudio, userQuery, verifyAuthUser } from "./helpers/harness";
import { accept, accepted, agreements, created, details, OPERATOR, person, terms, type Terms } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
const call = async (sql: string, p: unknown[] = []) => (await adminTx(async (q) => { await q("set local role service_role"); return q("select " + sql + " as r", p); })).rows[0].r;
const dollar = (months: 1 | 3 | null = null, plan: "solo" | "studio" = "studio"): Terms => terms({
  arrangement: "one_dollar", offer_months: months, grace_days: 0, plan, ...(plan === "solo" ? { practitioner_limit: 1, receptionist_limit: 0, list_price_minor: 4900 } : {}),
});
const offer = (studio: string, t: Terms) => call("public.offer_to_current_owner($1,$2,'Agreed by phone',$3,$4)", [studio, t, ...op]);
const say = (user: string, studio: string, agreement: string) => call("public.accept_current_offer($1,$2,$3)", [user, studio, agreement]);
const seen = async (user: string, studio: string) => (await userQuery(user, "select public.my_new_offer($1) as r", [studio])).rows[0].r;
const accepts = (attempt: string) => call("public.hone_accepted_offer($1)", [attempt]);
const price = async (attempt: string) => (await one("select public.hone_offer_price($1) as r", [attempt])).r;
async function chart(studio: string, user: string) {
  const practitioner = (await one("select id from public.practitioners where studio_id=$1 and user_id=$2", [studio, user])).id;
  const client = randomUUID();
  await adminQuery("insert into public.clients(id,studio_id,name) values ($1,$2,'Example client')", [client, studio]);
  await adminQuery("insert into public.sessions(studio_id,client_id,practitioner_id,modality) values ($1,$2,$3,'electrolysis')", [studio, client, practitioner]);
}
async function claim(user: string, studio: string, plan: string) {
  return (await one("select public.claim_hone_studio_plan($1,$2,$3,$4,'Test Owner','CA') as a", [user, studio, plan, randomUUID()])).a as { id: string; state: string };
}
const pay = (attempt: string, user: string, plan: string) =>
  adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,'initial_paid',now())", ["evt_" + attempt, attempt, user, plan, "cus_" + attempt, "sub_" + attempt, "in_" + attempt]);
async function subscriber(plan: "solo" | "studio" = "studio") {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await one("select public.claim_hone_signup($1,$2,'Paid studio','Test owner','CA') as a", [user, plan])).a.id as string;
  await pay(attempt, user, plan);
  return { user, attempt, studio: (await one("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).studio_id as string };
}

describe("a new studio with a price", () => {
  it("opens after acceptance, takes no new charts until it pays, and then costs $1", async () => {
    const s = await accepted(details(), { terms: dollar(3) });
    await expect(chart(s.studio, s.user)).rejects.toThrow(/subscription_payment_required/);
    expect((await userQuery(s.user, "select id from public.studios where id=$1", [s.studio])).rowCount).toBe(1);
    const attempt = await claim(s.user, s.studio, "studio");
    expect(attempt.state).toBe("open");
    expect(await accepts(attempt.id)).toMatchObject({ agreement_id: s.agreement, plan: "studio", coupon: "hone_1usd_studio_3m", discount_minor: 9800, months: 3, after: "standard" });
    expect(await price(attempt.id)).toBeNull();
    await pay(attempt.id, s.user, "studio");
    await chart(s.studio, s.user);
    expect(await price(attempt.id)).toBe(100);
    await call("public.sync_hone_subscription_changes($1)", [JSON.stringify({ solo: 4900, studio: 9900 })]);
    expect((await one("select price_minor from public.hone_subscription_changes where studio_id=$1 order by id desc limit 1", [s.studio])).price_minor).toBe(100);
  });

  it("another plan has no $1 price, and a standard price needs no coupon", async () => {
    const s = await accepted(details(), { terms: dollar(null, "solo") });
    expect(await accepts((await claim(s.user, s.studio, "studio")).id)).toBeNull();
    const t = await accepted(details(), { terms: terms({ arrangement: "standard", grace_days: 0 }) });
    expect(await accepts((await claim(t.user, t.studio, "studio")).id)).toBeNull();
    await expect(chart(t.studio, t.user)).rejects.toThrow(/subscription_payment_required/);
  });

  it("the $1 price ends by itself after the agreed months, and an ongoing one does not", async () => {
    for (const [months, after] of [[1, null], [null, 100]] as const) {
      const s = await accepted(details(), { terms: dollar(months) });
      const { id } = await claim(s.user, s.studio, "studio");
      await pay(id, s.user, "studio");
      const late = await adminTx(async (q) => {
        await q("alter table public.hone_studio_agreements disable trigger hone_studio_agreements_guard");
        await q("update public.hone_studio_agreements set accepted_at = now() - interval '2 months' where id=$1", [s.agreement]);
        await q("update public.hone_signup_attempts set created_at = now() - interval '2 months' where id=$1", [id]);
        const r = (await q("select public.hone_offer_price($1) as r", [id])).rows[0].r;
        await q("alter table public.hone_studio_agreements enable trigger hone_studio_agreements_guard");
        return r;
      });
      expect(late).toBe(after);
    }
  });

  it("refuses other seats than the plan's, and months without the $1 price", async () => {
    await expect(created(details(), { terms: { ...dollar(), practitioner_limit: 5 } })).rejects.toThrow(/paid_seats/);
    await expect(created(details(), { terms: terms({ offer_months: 3 }) })).rejects.toThrow(/offer_months/);
    await expect(created(details(), { terms: { ...dollar(), offer_months: 2 } })).rejects.toThrow(/check constraint/);
  });
});

describe("an offer for a studio that has an owner", () => {
  it("changes nothing until this owner accepts it, and the studio then has seven days to pay", async () => {
    const s = await accepted();
    const made = await offer(s.studio, dollar());
    expect(made.status).toBe("offered");
    expect((await agreements(s.studio)).map((a) => a.state)).toEqual(["accepted", "sent"]);
    await chart(s.studio, s.user);
    const member = await seedMember({ studioId: s.studio } as never, "no-owner");
    expect(await seen(member.userId, s.studio)).toBeNull();
    expect(await say(member.userId, s.studio, made.agreement_id)).toEqual({ status: "none" });
    expect(await seen(s.user, s.studio)).toMatchObject({ offer: { agreement_id: made.agreement_id, plan: "studio", paid: true }, agreed: null, running: false });
    expect(await say(s.user, s.studio, made.agreement_id)).toMatchObject({ status: "accepted", arrangement: "one_dollar", months: null, subscription: null });
    expect((await say(s.user, s.studio, made.agreement_id)).status).toBe("accepted");
    expect((await agreements(s.studio)).map((a) => a.state)).toEqual(["superseded", "accepted"]);
    expect(await seen(s.user, s.studio)).toMatchObject({ offer: null, agreed: { plan: "studio" }, running: false });
    await chart(s.studio, s.user);
    const days = (await one("select extract(epoch from public.hone_free_access_stops_at($1) - now())/86400 as d", [s.studio])).d;
    expect(Number(days)).toBeGreaterThan(6.9);
    expect(Number(days)).toBeLessThanOrEqual(7);
  });

  it("an invited second owner joins as before and never sees or accepts it", async () => {
    const s = await accepted();
    const made = await offer(s.studio, dollar());
    const email = randomUUID() + "@example.test";
    await adminQuery("insert into public.pending_invitations(studio_id,email,role) values ($1,$2,'owner')", [s.studio, email]);
    const second = await person(email);
    const listed = (await userQuery(second, "select public.my_studio_offers() as r")).rows[0].r as { status: string }[];
    expect(listed.map((o) => o.status)).not.toContain("open");
    expect((await accept(second, made.agreement_id)).status).toBe("changed");
    expect((await one("select public.admin_accept_pending_invitation($1) as r", [second])).r.status).toBe("linked");
  });

  it("a newer offer replaces the last one, and a withdrawn one cannot be accepted", async () => {
    const s = await accepted();
    const first = await offer(s.studio, dollar());
    const next = await offer(s.studio, dollar(3));
    expect(await say(s.user, s.studio, first.agreement_id)).toEqual({ status: "changed" });
    expect(await call("public.withdraw_current_offer($1,$2,$3,$4)", [s.studio, next.agreement_id, ...op])).toBe("withdrawn");
    expect(await say(s.user, s.studio, next.agreement_id)).toEqual({ status: "changed" });
    expect((await seen(s.user, s.studio)).offer).toBeNull();
    expect((await agreements(s.studio)).filter((a) => a.state === "accepted")).toHaveLength(1);
  });

  it("a running subscription keeps its price until Stripe has the new one", async () => {
    const s = await subscriber();
    expect((await offer(s.studio, terms())).status).toBe("running_subscription");
    expect((await offer(s.studio, dollar(null, "solo"))).status).toBe("other_plan");
    expect((await offer(s.studio, terms({ arrangement: "standard" }))).status).toBe("same");
    const made = await offer(s.studio, dollar());
    expect(await say(s.user, s.studio, made.agreement_id)).toMatchObject({ status: "accepted", subscription: "sub_" + s.attempt });
    expect(await price(s.attempt)).toBeNull();
    expect(await call("public.note_offer_price($1)", [made.agreement_id])).toBe(true);
    expect(await price(s.attempt)).toBe(100);
    await chart(s.studio, s.user);
  });

  it("the $1 price ends with a plan change or a cancellation, and only a newer offer brings it back", async () => {
    const ended = async (s: { attempt: string; user: string; studio: string }, agreement: string) => {
      expect(await price(s.attempt)).toBeNull();
      expect(await accepts(s.attempt)).toBeNull();
      expect((await seen(s.user, s.studio)).agreed).toBeNull();
      expect(await call("public.note_offer_price($1)", [agreement])).toBe(false);
    };
    const agreed = async () => {
      const s = await subscriber();
      const made = await offer(s.studio, dollar());
      await say(s.user, s.studio, made.agreement_id);
      await call("public.note_offer_price($1)", [made.agreement_id]);
      expect(await price(s.attempt)).toBe(100);
      return { ...s, agreement: made.agreement_id as string };
    };
    const changed = await agreed();
    for (const plan of ["solo", "studio"]) await adminQuery("update public.hone_signup_attempts set plan=$2 where id=$1", [changed.attempt, plan]);
    await ended(changed, changed.agreement);

    const s = await agreed();
    const cancel = (subscription: string) => call("public.record_hone_subscription_canceled($1,$2,$3,$4)", [subscription, "cus_" + s.attempt, s.attempt, s.user]);
    const restart = async (subscription: string) => {
      const { id } = await call("public.claim_hone_restart($1,$2)", [s.studio, s.user]);
      return call("public.apply_hone_restart_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now(),$7)",
        ["evt_" + subscription, s.attempt, s.user, "cus_" + s.attempt, subscription, "in_" + subscription, id]);
    };
    expect(await cancel("sub_" + s.attempt)).toBe(true);
    expect(await restart("sub_second_" + s.attempt)).toBe("restarted");
    await ended(s, s.agreement);

    expect(await cancel("sub_second_" + s.attempt)).toBe(true);
    const next = await offer(s.studio, dollar());
    await say(s.user, s.studio, next.agreement_id);
    expect(await accepts(s.attempt)).toMatchObject({ agreement_id: next.agreement_id });
    expect(await restart("sub_third_" + s.attempt)).toBe("restarted");
    expect(await price(s.attempt)).toBe(100);
  });

  const consent = (s: { attempt: string; user: string }, plan: string, cents: number, ago: string) => adminQuery(
    `insert into public.hone_checkout_consents (attempt_id, user_id, kind, text_version, plan, price_minor, price_currency, charge_text, accepted_at, subscription_id)
      values ($1,$2,'recurring_charge','test-1',$3,$4,'usd','Words',now() - $5::interval,$6)`, [s.attempt, s.user, plan, cents, ago, "sub_" + s.attempt]);
  const recorded = async (studio: string) => {
    await call("public.sync_hone_subscription_changes($1)", [JSON.stringify({ solo: 4900, studio: 9900 })]);
    return (await one("select state, price_minor from public.hone_subscription_changes where studio_id=$1 order by id desc limit 1", [studio])) as { state: string; price_minor: number };
  };
  async function boughtForOne() {
    const s = await accepted(details(), { terms: dollar() });
    const { id } = await claim(s.user, s.studio, "studio");
    await pay(id, s.user, "studio");
    await consent({ attempt: id, user: s.user }, "studio", 100, "0 seconds");
    return { ...s, attempt: id };
  }

  it("a new standard price counts once Stripe has it, and a subscription that ended is worth what it last cost", async () => {
    const s = await boughtForOne();
    expect(await recorded(s.studio)).toEqual({ state: "active", price_minor: 100 });
    const next = await offer(s.studio, terms({ arrangement: "standard" }));
    expect((await say(s.user, s.studio, next.agreement_id)).status).toBe("accepted");
    expect(await recorded(s.studio)).toEqual({ state: "active", price_minor: 100 });
    await call("public.note_offer_price($1)", [next.agreement_id]);
    expect(await price(s.attempt)).toBe(9900);
    expect(await recorded(s.studio)).toEqual({ state: "active", price_minor: 9900 });
    await call("public.record_hone_subscription_canceled($1,$2,$3,$4)", ["sub_" + s.attempt, "cus_" + s.attempt, s.attempt, s.user]);
    expect(await price(s.attempt)).toBeNull();
    expect(await recorded(s.studio)).toEqual({ state: "ended", price_minor: 9900 });
  });

  it("an old consent to $1 does not bring the price back after a plan change and back", async () => {
    const s = await boughtForOne();
    for (const plan of ["solo", "studio"]) await adminQuery("update public.hone_signup_attempts set plan=$2 where id=$1", [s.attempt, plan]);
    expect((await recorded(s.studio)).price_minor).toBe(9900);
  });

  it("a payment that was agreed to before the $1 offer was accepted costs the full price", async () => {
    const s = await accepted(details(), { terms: dollar() });
    const { id } = await claim(s.user, s.studio, "studio");
    await pay(id, s.user, "studio");
    await consent({ attempt: id, user: s.user }, "studio", 9900, "10 minutes");
    expect(await price(id)).toBeNull();
    expect((await recorded(s.studio)).price_minor).toBe(9900);
  });

  it("an ended studio is offered only the plan that it can start again", async () => {
    const s = await subscriber("solo");
    await call("public.record_hone_subscription_canceled($1,$2,$3,$4)", ["sub_" + s.attempt, "cus_" + s.attempt, s.attempt, s.user]);
    expect((await offer(s.studio, dollar())).status).toBe("other_plan");
    expect((await offer(s.studio, dollar(null, "solo"))).status).toBe("offered");
    expect((await offer(s.studio, terms())).status).toBe("offered");
  });

  it("refuses a team that does not fit, a closed studio and one without an owner", async () => {
    const s = await accepted();
    await seedMember({ studioId: s.studio } as never, "team");
    const made = await offer(s.studio, dollar(null, "solo"));
    expect(await say(s.user, s.studio, made.agreement_id)).toEqual({ status: "team_too_big" });
    const waiting = await created();
    expect((await offer(waiting.studio, dollar())).status).toBe("no_owner");
    const closed = await seedStudio("offer-closed");
    await call("public.close_studio_access($1,'suspended','none','Test',$2,$3)", [closed.studioId, ...op]);
    expect(["no_owner", "closed"]).toContain((await offer(closed.studioId, dollar())).status);
  });
});

describe("rights and the way back", () => {
  it("only the server calls the commands, and only an owner reads the offer", async () => {
    const id = randomUUID();
    const calls = [`hone_accepted_offer('${id}')`, `hone_offer_price('${id}')`, `offer_to_current_owner('${id}','{}','x','${id}','a@example.test')`,
      `withdraw_current_offer('${id}','${id}','${id}','a@example.test')`, `accept_current_offer('${id}','${id}','${id}')`, `note_offer_price('${id}')`];
    for (const role of ["anon", "authenticated"] as const) for (const c of calls) await expect(asRole(role, (q) => q("select public." + c)), role + c).rejects.toThrow(/permission denied/);
    await expect(asRole("anon", (q) => q(`select public.my_new_offer('${id}')`))).rejects.toThrow(/permission denied/);
    await expect(asRole("authenticated", (q) => q("select * from public.hone_offer_prices"))).rejects.toThrow(/permission denied/);
    await expect(asRole("service_role", (q) => q("update public.hone_offer_prices set applied_at=now()"))).rejects.toThrow(/permission denied/);
  });

  it("the way back stops while an offer with a price exists", async () => {
    await accepted(details(), { terms: dollar() });
    const down = readFileSync("supabase/rollbacks/0633_paid_offers.down.sql", "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
    await expect(adminTx((q) => q(down))).rejects.toThrow(/a paid offer exists/);
  });
});
