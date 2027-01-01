// 0602: what an owner agreed to before a Checkout is saved for their own purchase only, once, and stays as it was.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
  CHARGE_CONSENT_LABEL, chargeConsentDetails, CHARGE_CONSENT_VERSION, PLAN_CHANGE_CONSENT_VERSION, PLAN_CHANGE_DETAILS, planChangeConsentLabel,
  recordCheckoutConsents, recordPlanChangeConsent,
} from "@/lib/subscriptions/charge-consent";
import { COMMERCIAL_AGREEMENT, type RowFilter } from "@/lib/subscriptions/policy-consent";
import { CURRENT_POLICY_HEADERS } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { adminQuery, adminTx, asRole, closePool, userQuery, verifyAuthUser, type UserQuery } from "./helpers/harness";
import { databaseSavesPolicyOf } from "./helpers/launch-day-policy";
import { EARLIER } from "./helpers/policy-version-sql";

afterAll(closePool);
databaseSavesPolicyOf();

type Run = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
const dbWith = (run: Run) => ({
  rpc: async (fn: string, args: Record<string, unknown>) => {
    const names = Object.keys(args);
    const { rows } = await run(`select public.${fn}(${names.map((name, i) => `${name} => $${i + 1}`).join(",")}) as r`, Object.values(args));
    return { data: rows[0].r, error: null };
  },
  from: (table: string) => ({
    select: (columns: string) => {
      const where: string[] = [], values: string[] = [];
      const filter: RowFilter = {
        eq: (column, value) => { values.push(value); where.push(`${column} = $${values.length}`); return filter; },
        is: (column) => { where.push(`${column} is null`); return filter; },
        then: (done, failed) =>
          run(`select ${columns} from public.${table} where ${where.join(" and ")}`, values)
            .then(({ rows }) => ({ data: rows as { kind: string; text_version: string }[], error: null })).then(done, failed),
      };
      return filter;
    },
  }),
});
// The application's header, as PostgREST hands it to the database (0664).
const named = async (q: UserQuery) => { await q("select set_config('request.headers', $1, true)", [JSON.stringify(CURRENT_POLICY_HEADERS)]); };
const db = dbWith((sql, params) => adminTx(async (q) => { await named(q); return q(sql, params); }));
async function owner(plan: "solo" | "studio" = "solo") {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,$2,'Example studio','Test owner','US') as a", [user, plan])).rows[0].a.id as string;
  return { user, attempt, plan };
}
const saved = async (attempt: string) => (await adminQuery(
  `select kind, text_version, plan, price_minor, price_currency, charge_text, request_id, user_id, accepted_at
   from public.hone_checkout_consents where attempt_id=$1 order by request_id nulls first, kind`, [attempt])).rows;
const bind = async (o: { attempt: string; user: string }, checkout: string) =>
  (await adminQuery("select public.bind_hone_checkout($1,$2,$3,'https://checkout.example.test') as r", [o.attempt, o.user, checkout])).rows[0].r as boolean;
async function paidOwner(plan: "solo" | "studio") {
  const o = await owner(plan);
  const customer = "cus_" + randomUUID(), subscription = "sub_" + randomUUID(), checkout = "cs_" + randomUUID();
  await recordCheckoutConsents(db, o);
  expect(await bind(o, checkout)).toBe(true);
  expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,$7,$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + randomUUID(), o.attempt, o.user, customer, subscription, "in_" + randomUUID(), plan])).rows[0].r).toBe("provisioned");
  const studio = (await adminQuery("select studio_id from public.hone_signup_attempts where id=$1", [o.attempt])).rows[0].studio_id as string;
  return { ...o, studio, customer, subscription, checkout };
}
async function endedOwner() {
  const o = await paidOwner("studio");
  await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.subscription, o.customer, o.attempt, o.user]);
  const restart = (await adminQuery("select public.claim_hone_restart($1,$2,null) as r", [o.studio, o.user])).rows[0].r.id as string;
  return { ...o, restart };
}

const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
const UP = inTransaction("supabase/migrations/0602_subscription_tax_and_consent.sql");
const DOWN = inTransaction("supabase/rollbacks/0602_subscription_tax_and_consent.down.sql");

type Studio = { studio: string; user: string; attempt: string };
const startsOn = "January 24, 2027";
const ask = async (o: Studio, target: string, version: string | null = null, actor = o.user) => (await userQuery(actor,
  "select public.request_hone_subscription_change($1,$2,$3,case when $2='solo' then public.my_hone_solo_impact($1)->>'version' end) as d",
  [o.studio, target, version])).rows[0].d as { result: string; id: string };
const claim = async (id: string | null) => (await adminQuery("select public.claim_hone_subscription_change($1) as j", [id])).rows[0].j;
const finish = async (id: string) => (await adminQuery("select public.finish_hone_subscription_change($1,true) as r", [id])).rows[0].r;
const confirm = (change: string, user: string, plan: "solo" | "studio" = "studio") => recordPlanChangeConsent(db, { change, user, from: plan === "solo" ? "studio" : "solo", plan, startsOn });
const row = async (o: Studio) => (await adminQuery("select plan, change_target, retry_change_at from public.hone_signup_attempts where id=$1", [o.attempt])).rows[0];
const changeRows = async (o: Studio) => (await saved(o.attempt)).filter((r) => r.request_id !== null);
const wait = (o: Studio, minutes: number) =>
  adminQuery("update public.hone_signup_attempts set retry_change_at=now()-make_interval(mins=>$2) where id=$1", [o.attempt, minutes]);
/** The scheduled job, as often as it takes to have looked at everything that waits. */
async function runJob(): Promise<string[]> {
  const seen: string[] = [];
  for (let n = 0; n < 200; n++) {
    const job = await claim(null);
    if (!job) return seen;
    seen.push(job.id);
  }
  throw new Error("the job never came to an end");
}
async function secondOwner(o: Studio, role = "owner", active = true) {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,role,email,active) values($1,$2,'Second','practitioner',$3,true)", [o.studio, user, user + "@example.test"]);
  await adminQuery("update public.practitioners set role=$3, active=$4 where studio_id=$1 and user_id=$2", [o.studio, user, role, active]);
  return user;
}

describe("0602: a plan change waits for its own saved consent", () => {
  it("a request is not carried out before the consent is saved, by nobody, and is carried out once after it", async () => {
    const o = await paidOwner("solo");
    const { id, result } = await ask(o, "studio");
    expect(result).toBe("pending");
    // The job runs between the request and the consent: it leaves the request alone.
    expect(await runJob()).not.toContain(id);
    expect(await row(o)).toMatchObject({ plan: "solo", change_target: "studio" });
    await confirm(id, o.user);
    expect(await changeRows(o)).toEqual([{
      request_id: id, user_id: o.user, kind: "recurring_charge", text_version: PLAN_CHANGE_CONSENT_VERSION, plan: "studio", price_minor: 9900,
      price_currency: "usd", charge_text: planChangeConsentLabel("solo", "studio", startsOn) + " " + PLAN_CHANGE_DETAILS, accepted_at: expect.any(Date),
    }]);
    expect(await claim(id)).toMatchObject({ id, target: "studio", plan: "solo", attempt: o.attempt });
    expect(await claim(id)).toBeNull();
    expect(await row(o)).toMatchObject({ change_target: "studio" });
    expect(await finish(id)).toBe(true);
    expect(await row(o)).toMatchObject({ plan: "studio", change_target: null });
    expect(await changeRows(o)).toHaveLength(1);
  });

  it("the job carries out a confirmed change whose owner never came back, however long it waited", async () => {
    const o = await paidOwner("solo");
    const { id } = await ask(o, "studio");
    await confirm(id, o.user);
    await wait(o, 60);
    expect(await runJob()).toContain(id);
    expect(await row(o)).toMatchObject({ change_target: "studio" });
  });

  it("asked for by its own id without a consent it is dropped at once, and a consent that comes after that is refused", async () => {
    const o = await paidOwner("solo");
    const { id } = await ask(o, "studio");
    expect(await claim(id)).toBeNull();
    expect(await row(o)).toEqual({ plan: "solo", change_target: null, retry_change_at: null });
    await expect(confirm(id, o.user)).rejects.toThrow("consent_not_recorded");
    expect(await finish(id)).toBe(false);
    expect((await userQuery(o.user, "select public.my_hone_billing_status($1) as s", [o.studio])).rows[0].s).toMatchObject({ plan: "solo", pending: null });
    const again = await ask(o, "studio", id);
    expect(again.result).toBe("pending");
    expect(again.id).not.toBe(id);
  });

  it("the job drops an unconfirmed change after five minutes, not before, and gives a confirmed one time", async () => {
    const [young, old, late] = [await paidOwner("solo"), await paidOwner("solo"), await paidOwner("solo")];
    const ids = [await ask(young, "studio"), await ask(old, "studio"), await ask(late, "studio")].map((d) => d.id);
    await wait(young, 4);
    await wait(old, 6);
    await wait(late, 6);
    await confirm(ids[2], late.user);
    const seen = await runJob();
    expect(seen).toContain(ids[2]);
    expect(seen).not.toContain(ids[0]);
    expect(seen).not.toContain(ids[1]);
    expect(await row(young)).toMatchObject({ change_target: "studio" });
    expect(await row(old)).toMatchObject({ plan: "solo", change_target: null });
  });

  it("the same press three times leaves one row, and the change goes ahead once", async () => {
    const o = await paidOwner("solo");
    const jobs = await Promise.all([1, 2, 3].map(async () => {
      const { id, result } = await ask(o, "studio");
      expect(result).toBe("pending");
      await confirm(id, o.user);
      return claim(id);
    }));
    expect(jobs.filter(Boolean)).toHaveLength(1);
    expect(await changeRows(o)).toHaveLength(1);
  });

  // Two owners exist only on Studio, because Solo has one seat, so the move they can both press is the one to Solo.
  it("two owners press together: only the one who subscribed gets a change, and only their confirmation is saved, under their name", async () => {
    const o = await paidOwner("studio");
    const other = await secondOwner(o);
    const [paying, second] = await Promise.all([ask(o, "solo"), ask(o, "solo", null, other)]);
    expect([paying.result, second]).toEqual(["pending", { result: "billing_owner" }]);
    const saves = await Promise.allSettled([other, o.user].map((user) => confirm(paying.id, user, "solo")));
    expect(saves.map((s) => s.status)).toEqual(["rejected", "fulfilled"]);
    expect((await Promise.all([claim(paying.id), claim(paying.id)])).filter(Boolean)).toHaveLength(1);
    expect((await changeRows(o)).map((r) => [r.kind, r.user_id])).toEqual([["recurring_charge", o.user]]);
    expect(await finish(paying.id)).toBe(true);
    expect(await row(o)).toMatchObject({ plan: "solo", change_target: null });
  });

  it("a claim that arrives while the consent is being saved waits for it and never drops the change", async () => {
    const o = await paidOwner("solo");
    const { id } = await ask(o, "studio");
    let second: Promise<unknown> | undefined;
    await adminTx(async (q) => {
      expect((await q("select public.record_hone_plan_change_consent($1,$2,'studio',9900,'usd','v','w') as r", [id, o.user])).rows[0].r).toBe(true);
      second = claim(id);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(await second).toMatchObject({ id, target: "studio" });
  });

  it("refuses a stranger, a practitioner, an owner who left, another plan, another change, and a change that is over", async () => {
    const o = await paidOwner("studio");
    const [member, left] = [await secondOwner(o, "practitioner"), await secondOwner(o, "owner", false)];
    await adminQuery("update public.practitioners set active=false where studio_id=$1 and user_id=$2", [o.studio, member]);
    const { id, result } = await ask(o, "solo");
    expect(result).toBe("pending");
    await adminQuery("update public.practitioners set role='practitioner' where studio_id=$1 and user_id=$2", [o.studio, member]);
    for (const user of [randomUUID(), member, left]) await expect(confirm(id, user, "solo")).rejects.toThrow("consent_not_recorded");
    await expect(confirm(id, o.user, "studio")).rejects.toThrow("consent_not_recorded");
    await expect(confirm(randomUUID(), o.user, "solo")).rejects.toThrow("consent_not_recorded");
    expect(await changeRows(o)).toEqual([]);
    await confirm(id, o.user, "solo");
    await claim(id);
    await finish(id);
    await expect(confirm(id, o.user, "solo")).rejects.toThrow("consent_not_recorded");
    expect(await changeRows(o)).toHaveLength(1);
  });

  it("cancel and undo need no consent and are never dropped", async () => {
    const o = await paidOwner("solo");
    const stop = await ask(o, "cancel");
    await wait(o, 60);
    expect(await claim(stop.id)).toMatchObject({ target: "cancel" });
    await wait(o, 60);
    expect(await runJob()).toContain(stop.id);
    const end = new Date(Date.now() + 86400_000).toISOString();
    await adminQuery("select public.finish_hone_cancel_change($1,true,$2,now())", [stop.id, end]);
    const undo = await ask(o, "resume", stop.id);
    await wait(o, 60);
    expect(await claim(undo.id)).toMatchObject({ target: "resume" });
    expect(await row(o)).toMatchObject({ change_target: "resume" });
    expect(await changeRows(o)).toEqual([]);
  });

  it("nobody signed in can save it, and down then up gives the same commands and grants", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.record_hone_plan_change_consent($1,$1,'studio',9900,'usd','v','w')", [randomUUID()]))).rejects.toThrow(/permission denied/);
    }
    const state = async (q: UserQuery) => (await q(
      `select p.proname, md5(pg_get_functiondef(p.oid)) as body, array(select r.rolname::text from pg_roles r
         where r.rolname in ('anon','authenticated','service_role') and has_function_privilege(r.oid, p.oid, 'execute') order by 1) as callers
       from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in
         ('claim_hone_subscription_change','record_hone_checkout_consents','record_hone_plan_change_consent') order by 1`)).rows;
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      const before = await state(q);
      expect(before.map((r) => [r.proname, r.callers])).toEqual([
        ["claim_hone_subscription_change", ["service_role"]], ["record_hone_checkout_consents", ["service_role"]], ["record_hone_plan_change_consent", ["service_role"]],
      ]);
      await q("delete from public.hone_checkout_consents");
      await q("delete from public.hone_subscription_notices where renews_at is not null");
      await q(DOWN);
      const back = await state(q);
      expect(back.map((r) => [r.proname, r.callers])).toEqual([["claim_hone_subscription_change", ["service_role"]]]);
      expect(back[0].body).not.toBe(before[0].body);
      const first = readFileSync("supabase/migrations/0389_subscription_self_service.sql", "utf8");
      const body = /function public\.claim_hone_subscription_change\(p_id uuid\)[\s\S]*?\$\$([\s\S]*?)\$\$;/.exec(first)![1];
      expect((await q("select prosrc from pg_proc where oid='public.claim_hone_subscription_change(uuid)'::regprocedure")).rows[0].prosrc).toBe(body);
      await q(UP);
      expect(await state(q)).toEqual(before);
      await expect(q(UP)).rejects.toThrow(/0602 requires the exact 0389/);
      throw undone;
    })).rejects.toBe(undone);
  });
});

describe("0602: the consent before a Checkout", () => {
  it("keeps the Terms, the Privacy Policy and the monthly charge apart, each with its version, and the charge with its words", async () => {
    const o = await owner();
    await recordCheckoutConsents(db, o);
    const [terms, privacy] = [POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON];
    const none = { plan: null, price_minor: null, price_currency: null, charge_text: null };
    const all = { request_id: null, user_id: o.user, accepted_at: expect.any(Date) };
    expect(await saved(o.attempt)).toEqual([
      { ...all, ...none, kind: "privacy", text_version: privacy },
      { ...all, kind: "recurring_charge", text_version: CHARGE_CONSENT_VERSION, plan: "solo", price_minor: 4900, price_currency: "usd",
        charge_text: [COMMERCIAL_AGREEMENT, CHARGE_CONSENT_LABEL, chargeConsentDetails("solo")].join(" ") },
      { ...all, ...none, kind: "terms", text_version: terms },
    ]);
  });

  it("a database that still names an older version stops the purchase, although the save itself worked", async () => {
    const undone = new Error("undo");
    const o = await owner();
    await expect(adminTx(async (q) => {
      await q(`create or replace function public.current_terms_version() returns text language sql immutable set search_path='' as $$select '${EARLIER}'::text$$`);
      await expect(recordCheckoutConsents(dbWith(q as Run), o)).rejects.toThrow("policy_version_not_saved");
      throw undone;
    })).rejects.toBe(undone);
  });

  it("the server's own role can read the saved version back", async () => {
    const o = await owner();
    await recordCheckoutConsents(db, o);
    const undone = new Error("undo");
    await expect(adminTx(async (q) => {
      await q("set local role service_role");
      expect((await q("select kind from public.hone_checkout_consents where attempt_id=$1", [o.attempt])).rows).toHaveLength(3);
      throw undone;
    })).rejects.toBe(undone);
  });

  it("the same consent again, also at the same moment, stays one record with its first time", async () => {
    const o = await owner();
    await recordCheckoutConsents(db, o);
    const first = await saved(o.attempt);
    await Promise.all([1, 2, 3].map(() => recordCheckoutConsents(db, o)));
    expect(await saved(o.attempt)).toEqual(first);
  });

  it("other words are another record beside the first", async () => {
    const o = await owner();
    await recordCheckoutConsents(db, o);
    expect((await adminQuery("select public.record_hone_checkout_consents($1,$2,null,'solo',5900,'usd','2027-06-01','New words') as r", [o.attempt, o.user])).rows[0].r).toBe(true);
    expect((await saved(o.attempt)).filter((r) => r.kind === "recurring_charge").map((r) => r.price_minor).sort()).toEqual([4900, 5900]);
  });

  it("refuses another person, another plan, and a purchase that is not open", async () => {
    const o = await owner();
    for (const wrong of [{ ...o, user: randomUUID() }, { ...o, plan: "studio" as const }, { ...o, attempt: randomUUID() }, { ...o, restart: randomUUID() }]) {
      await expect(recordCheckoutConsents(db, wrong)).rejects.toThrow("consent_not_recorded");
    }
    await adminQuery("select public.expire_hone_checkout($1,$2,null)", [o.attempt, o.user]);
    await expect(recordCheckoutConsents(db, o)).rejects.toThrow("consent_not_recorded");
    expect(await saved(o.attempt)).toEqual([]);
  });

  it("a restart has its own record beside the first purchase, and only for the restart that is claimed", async () => {
    const o = await endedOwner();
    await expect(recordCheckoutConsents(db, { ...o, restart: null })).rejects.toThrow("consent_not_recorded");
    await expect(recordCheckoutConsents(db, { ...o, restart: randomUUID() })).rejects.toThrow("consent_not_recorded");
    await recordCheckoutConsents(db, o);
    expect((await saved(o.attempt)).map((r) => [r.request_id, r.kind])).toEqual([
      [null, "privacy"], [null, "recurring_charge"], [null, "terms"],
      [o.restart, "privacy"], [o.restart, "recurring_charge"], [o.restart, "terms"],
    ]);
  });

  it("a charge without its amount or words, and Terms with an amount, are refused", async () => {
    const o = await owner();
    const insert = (kind: string, plan: string | null, cents: number | null, words: string | null) => adminQuery(
      "insert into public.hone_checkout_consents(attempt_id,user_id,kind,text_version,plan,price_minor,price_currency,charge_text) values($1,$2,$3,'v',$4,$5,$6,$7)",
      [o.attempt, o.user, kind, plan, cents, plan && "usd", words]);
    await expect(insert("recurring_charge", "solo", 4900, null)).rejects.toThrow(/hone_checkout_consents_charge/);
    await expect(insert("recurring_charge", "solo", null, "words")).rejects.toThrow(/hone_checkout_consents_charge/);
    await expect(insert("terms", "solo", 4900, "words")).rejects.toThrow(/hone_checkout_consents_charge/);
  });

  it("no signed-in person reads or writes it; the server reads it and writes it through the command only", async () => {
    const o = await owner();
    await recordCheckoutConsents(db, o);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select 1 from public.hone_checkout_consents"))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q("select public.record_hone_checkout_consents($1,$2,null,'solo',4900,'usd','v','w')", [o.attempt, o.user]))).rejects.toThrow(/permission denied/);
    }
    expect((await asRole("service_role", (q) => q("select 1 from public.hone_checkout_consents where attempt_id=$1", [o.attempt]))).rowCount).toBe(3);
    for (const change of ["update public.hone_checkout_consents set accepted_at=now()", "delete from public.hone_checkout_consents"]) {
      await expect(asRole("service_role", (q) => q(change))).rejects.toThrow(/permission denied/);
    }
  });

  const proof = async (ids: string[]) => (await adminQuery(
    "select id, attempt_id, user_id, kind, text_version, plan, price_minor, price_currency, charge_text, accepted_at, checkout_id, subscription_id from public.hone_checkout_consents where id=any($1) order by id", [ids])).rows;
  const rowsOf = async (attempts: string[]) => (await adminQuery("select id from public.hone_checkout_consents where attempt_id=any($1)", [attempts])).rows.map((r) => r.id as string);
  const without = (rows: Record<string, unknown>[], link: Record<string, null>) => rows.map((r) => ({ ...r, ...link }));

  const payments = async (attempt: string) => (await adminQuery(
    "select request_id, kind, checkout_id, subscription_id from public.hone_checkout_consents where attempt_id=$1 order by accepted_at, kind", [attempt])).rows;

  it("names the Checkout once the purchase has one, also for other words during it, and the subscription once it is paid", async () => {
    const o = await owner();
    await recordCheckoutConsents(db, o);
    expect((await payments(o.attempt)).map((r) => [r.checkout_id, r.subscription_id])).toEqual(Array(3).fill([null, null]));
    await bind(o, "cs_first");
    await adminTx(async (q) => {
      await named(q);
      await q("select public.record_hone_checkout_consents($1,$2,null,'solo',5900,'usd','2027-06-01','New words')", [o.attempt, o.user]);
    });
    expect(await bind(o, "cs_other")).toBe(false);
    expect((await payments(o.attempt)).map((r) => [r.checkout_id, r.subscription_id])).toEqual(Array(4).fill(["cs_first", null]));
    await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now())",
      ["evt_" + randomUUID(), o.attempt, o.user, "cus_" + o.user, "sub_" + o.user, "in_" + o.user]);
    expect((await payments(o.attempt)).map((r) => [r.checkout_id, r.subscription_id])).toEqual(Array(4).fill(["cs_first", "sub_" + o.user]));
  });

  it("a plan change names the subscription it changes; a restart its own new one; the first ones keep theirs", async () => {
    const o = await paidOwner("solo");
    const { id } = await ask(o, "studio");
    await confirm(id, o.user);
    await claim(id);
    expect(await finish(id)).toBe(true);
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.subscription, o.customer, o.attempt, o.user]);
    const restart = async (expired: string | null) => (await adminQuery("select public.claim_hone_restart($1,$2,$3) as r", [o.studio, o.user, expired])).rows[0].r.id as string;
    const given = await restart(null);
    await recordCheckoutConsents(db, { ...o, plan: "studio", restart: given });
    await adminQuery("update public.hone_signup_attempts set restart_started_at=now()-interval '5 minutes' where id=$1", [o.attempt]);
    const taken = await restart(given);
    expect(taken).not.toBe(given);
    await recordCheckoutConsents(db, { ...o, plan: "studio", restart: taken });
    const second = "sub_" + randomUUID();
    expect((await adminQuery("select public.apply_hone_restart_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now(),$7) as r",
      ["evt_" + randomUUID(), o.attempt, o.user, o.customer, second, "in_" + randomUUID(), taken])).rows[0].r).toBe("restarted");
    const ids = new Map((await payments(o.attempt)).map((r) => [r.request_id, [r.checkout_id, r.subscription_id]]));
    expect(ids).toEqual(new Map<string | null, (string | null)[]>([
      [null, [o.checkout, o.subscription]], [id, [null, o.subscription]], [given, [null, null]], [taken, [null, second]],
    ]));
  });

  it("a consent that is being saved while the Checkout is bound gets its id, whichever is first", async () => {
    const o = await owner();
    let binding: Promise<unknown> | undefined;
    await adminTx(async (q) => {
      await q("select public.record_hone_checkout_consents($1,$2,null,'solo',4900,'usd','v','w')", [o.attempt, o.user]);
      binding = bind(o, "cs_race");
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(await binding).toBe(true);
    expect((await payments(o.attempt)).map((r) => r.checkout_id)).toEqual(Array(3).fill("cs_race"));
  });

  it("outlives an unfinished sign-up that the daily clean-up deletes: the words, the amount and the time stay, the link is empty", async () => {
    const two = [await owner(), await owner()];
    for (const o of two) await recordCheckoutConsents(db, o);
    await bind(two[1], "cs_unfinished");
    const ids = await rowsOf(two.map((o) => o.attempt));
    const before = await proof(ids);
    expect(before).toHaveLength(6);
    // With a Checkout the clean-up waits 90 days, so that a late payment still finds its purchase.
    await adminQuery("update public.hone_signup_attempts set last_activity_at=now()-case when session_id is null then interval '31 days' else interval '91 days' end where id=any($1)", [two.map((o) => o.attempt)]);
    await adminQuery("select public.purge_abandoned_hone_signups(30)");
    expect((await adminQuery("select 1 from public.hone_signup_attempts where id=any($1)", [two.map((o) => o.attempt)])).rowCount).toBe(0);
    expect(await proof(ids)).toEqual(without(before, { attempt_id: null }));
  });

  it("outlives a paid purchase whose studio is deleted, and then the account, for the purchase and the plan change", async () => {
    const o = await paidOwner("solo");
    const { id } = await ask(o, "studio");
    await confirm(id, o.user);
    const ids = await rowsOf([o.attempt]);
    const before = await proof(ids);
    expect(before).toHaveLength(4);
    expect(before.every((r) => r.subscription_id === o.subscription)).toBe(true);
    await adminQuery("delete from public.practitioners where studio_id=$1", [o.studio]);
    await adminQuery("delete from public.studios where id=$1", [o.studio]);
    expect((await adminQuery("select 1 from public.hone_signup_attempts where id=$1", [o.attempt])).rowCount).toBe(0);
    expect(await proof(ids)).toEqual(without(before, { attempt_id: null }));
    await adminQuery("delete from auth.users where id=$1", [o.user]);
    expect(await proof(ids)).toEqual(without(before, { attempt_id: null, user_id: null }));
  });

  it("outlives an account that is deleted while its sign-up is still open", async () => {
    const o = await owner();
    await recordCheckoutConsents(db, o);
    const ids = await rowsOf([o.attempt]);
    const before = await proof(ids);
    await adminQuery("delete from auth.users where id=$1", [o.user]);
    expect(await proof(ids)).toEqual(without(before, { attempt_id: null, user_id: null }));
  });

  it("the way back is refused while a consent is saved", async () => {
    await recordCheckoutConsents(db, await owner());
    await expect(adminTx((q) => q(DOWN))).rejects.toThrow(/0602 rollback refused/);
  });
});
