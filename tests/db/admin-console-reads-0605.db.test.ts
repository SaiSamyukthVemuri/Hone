// 0605: the operator's pages read the same state as the owner's page and the same lock as the bookings. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, userQuery, verifyAuthUser, type SeededStudio, type UserQuery } from "./helpers/harness";
import { accepted, day, details, OPERATOR, terms } from "./helpers/studio-offers";

afterAll(closePool);
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];

async function paidStudio(plan = "solo") {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await one("select public.claim_hone_signup($1,$2,'Paid studio','Test owner','CA') as a", [user, plan])).a.id as string;
  const [customer, subscription] = ["cus_" + user, "sub_" + user];
  expect((await one("select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,'initial_paid',now()) as r", ["evt_" + user, attempt, user, plan, customer, subscription, "in_" + user])).r).toBe("provisioned");
  const studio = (await one("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).studio_id as string;
  return { user, attempt, customer, subscription, ...(await seat(studio, user)) };
}
async function seat(studioId: string, userId: string): Promise<SeededStudio> {
  const practitionerId = (await one("select id from public.practitioners where studio_id=$1 and user_id=$2", [studioId, userId])).id;
  const clientId = randomUUID();
  await adminQuery("insert into public.clients(id,studio_id,name) values ($1,$2,'Example client')", [clientId, studioId]);
  return { studioId, userId, practitionerId, clientId };
}
let hour = 0;
const book = (s: SeededStudio) => adminQuery(
  `insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,status)
   select $1,$2,$3,t,t+interval '30 minutes',30,'confirmed' from (select date_trunc('hour',now())+make_interval(days=>60,hours=>$4) as t) x`,
  [s.studioId, s.clientId, s.practitionerId, hour++]);
const subscription = (studio: string) => one("select * from public.hone_admin_subscriptions($1)", [studio]);
const facts = (studio: string) => one("select * from public.hone_admin_studio_facts($1)", [studio]);
const failed = (attempt: string, days: number) => adminQuery("insert into public.hone_renewal_invoices(invoice_id,attempt_id,failed_at) values($1,$2,now()-make_interval(days=>$3))", ["in_" + randomUUID(), attempt, days]);

/** The operator's answer and what the database does with a booking must be one and the same. */
async function locked(s: SeededStudio): Promise<boolean> {
  const at = (await facts(s.studioId)).new_work_stops_at as Date | null;
  const refused = await book(s).then(() => false, () => true);
  expect(at !== null && at.getTime() <= Date.now()).toBe(refused);
  return refused;
}

describe("0605: subscriptions", () => {
  it("every state is the one the owner reads, with the ids Stripe knows", async () => {
    const s = await paidStudio();
    const same = async (status: string) => {
      const [mine, theirs] = [await subscription(s.studioId), (await userQuery(s.userId, "select public.my_hone_billing_status($1) as b", [s.studioId])).rows[0].b];
      expect(mine).toMatchObject({ status, plan: "solo", customer_id: s.customer, subscription_id: s.subscription, decides: true });
      expect([mine.status, mine.pending, mine.written_off, mine.unpaid_since !== null]).toEqual([theirs.status, theirs.pending, theirs.written_off, theirs.overdue]);
    };
    await same("active");
    expect(await locked(s)).toBe(false);
    await adminQuery("update public.hone_signup_attempts set cancel_at=now()+interval '9 days' where id=$1", [s.attempt]);
    await same("canceling");
    await adminQuery("update public.hone_signup_attempts set cancel_at=null where id=$1", [s.attempt]);
    await failed(s.attempt, 3);
    await same("past_due");
    expect(await locked(s)).toBe(false);
    expect((await facts(s.studioId)).new_work_stops_at.getTime()).toBeGreaterThan(Date.now() + 3 * 86_400_000);
    await failed(s.attempt, 8);
    await same("paused");
    expect(await locked(s)).toBe(true);
    await adminQuery("update public.hone_renewal_invoices set paid=true where attempt_id=$1", [s.attempt]);
    await same("active");
    expect(await locked(s)).toBe(false);
    await adminQuery("update public.hone_signup_attempts set canceled_at=now() where id=$1", [s.attempt]);
    await same("canceled");
    expect(await locked(s)).toBe(true);
  });

  it("a studio without a subscription has no row, and an open purchase is none", async () => {
    const s = await seedStudio("admin-none");
    expect(await subscription(s.studioId)).toBeUndefined();
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    await verifyAuthUser(user);
    const before = (await one("select count(*)::int as n from public.hone_admin_subscriptions()")).n;
    await adminQuery("select public.claim_hone_signup($1,'solo','Open studio','Test owner','CA')", [user]);
    expect((await one("select count(*)::int as n from public.hone_admin_subscriptions()")).n).toBe(before);
  });
});

describe("0605: payments that Hone holds", () => {
  it("are listed until somebody settles them", async () => {
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    await verifyAuthUser(user);
    const attempt = (await one("select public.claim_hone_signup($1,'studio','Held studio','Test owner','CA') as a", [user])).a.id;
    const mine = async () => (await adminQuery("select * from public.hone_admin_held_purchases() where attempt_id=$1", [attempt])).rows;
    expect(await mine()).toEqual([]);
    await adminQuery("update public.hone_signup_attempts set held_at=now(), held_reason='ambiguous_studio', held_invoice='in_held', customer_id=$2, subscription_id=$3 where id=$1", [attempt, "cus_" + user, "sub_" + user]);
    expect(await mine()).toMatchObject([{ reason: "ambiguous_studio", plan: "studio", studio_name: "Held studio", owner_email: user + "@example.test", target_studio_id: null, customer_id: "cus_" + user }]);
    expect((await one("select public.resolve_held_hone_signup($1,'release',null,'Test') as r", [attempt])).r).toBe("released");
    expect(await mine()).toEqual([]);
  });
});

describe("0605: facts of each studio", () => {
  it("last activity is the latest recorded work, and a studio without any has none", async () => {
    const s = await seedStudio("admin-facts");
    const quiet = await seedStudio("admin-quiet");
    await adminQuery("delete from public.appointments where studio_id=$1", [quiet.studioId]);
    expect(await facts(quiet.studioId)).toMatchObject({ last_activity_at: null, new_work_stops_at: null });
    await book(s);
    const latest = (await one("select max(updated_at) as at from public.appointments where studio_id=$1", [s.studioId])).at as Date;
    expect((await facts(s.studioId)).last_activity_at.getTime()).toBeGreaterThanOrEqual(latest.getTime());
    expect((await one("select count(*)::int as n from public.hone_admin_studio_facts() f")).n).toBe((await one("select count(*)::int as n from public.studios")).n);
  });

  it("the answer for one studio is the one it has in the list of all", async () => {
    const s = await seedStudio("admin-same");
    await book(s);
    const session = randomUUID();
    await adminQuery("insert into public.sessions(id,studio_id,client_id,practitioner_id,modality,created_at) values($1,$2,$3,$4,'electrolysis',now()+interval '1 day')", [session, s.studioId, s.clientId, s.practitionerId]);
    const both = async () => [await facts(s.studioId), await one("select * from public.hone_admin_studio_facts() where studio_id=$1", [s.studioId])];
    const [alone, listed] = await both();
    expect(alone).toEqual(listed);
    expect(alone.last_activity_at.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
  });

  it("free time that ran out locks as the booking does, and free access after a cancellation opens again", async () => {
    const free = await accepted(details(), { terms: terms({ arrangement: "free_until", free_through: await day(30) }) });
    const s = await seat(free.studio, free.user);
    expect(await locked(s)).toBe(false);
    expect((await facts(s.studioId)).new_work_stops_at).not.toBeNull();
    await adminQuery("alter table public.hone_studio_agreements disable trigger hone_studio_agreements_guard");
    try { await adminQuery("update public.hone_studio_agreements set free_ends_at=now()-interval '8 days' where studio_id=$1 and state='accepted'", [s.studioId]); }
    finally { await adminQuery("alter table public.hone_studio_agreements enable trigger hone_studio_agreements_guard"); }
    expect(await locked(s)).toBe(true);
    const now = (await one("select id from public.hone_studio_agreements where studio_id=$1 and state='accepted'", [s.studioId])).id;
    await adminQuery("select public.extend_free_access($1,$2,$3,'Agreed',$4,$5)", [s.studioId, now, terms(), OPERATOR.id, OPERATOR.email]);
    expect(await locked(s)).toBe(false);
    expect((await facts(s.studioId)).new_work_stops_at).toBeNull();
  });
});

describe("0605: who may ask, and the way back", () => {
  it("only the server", async () => {
    for (const command of ["hone_admin_subscriptions()", "hone_admin_held_purchases()", "hone_admin_studio_facts()"]) {
      for (const role of ["anon", "authenticated"] as const) await expect(asRole(role, (q) => q("select * from public." + command))).rejects.toThrow(/permission denied/);
      expect(Array.isArray((await asRole("service_role", (q) => q("select * from public." + command))).rows)).toBe(true);
    }
  });

  it("the way back removes the three commands and nothing else, and up again gives the same", async () => {
    const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
    const commands = async (q: UserQuery) => (await q("select oid::regprocedure::text as name, md5(pg_get_functiondef(oid)) as body, proacl::text as grants from pg_proc where pronamespace='public'::regnamespace and prokind='f' order by 1")).rows;
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      const before = await commands(q);
      await q(inTransaction("supabase/rollbacks/0605_admin_console_reads.down.sql"));
      expect(await commands(q)).toEqual(before.filter((c) => !c.name.startsWith("hone_admin_") || c.name.startsWith("hone_admin_invite")));
      await q(inTransaction("supabase/migrations/0605_admin_console_reads.sql"));
      expect(await commands(q)).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});
