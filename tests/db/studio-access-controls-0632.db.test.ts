// 0632: suspend, archive, reinstate, take a person out, ask for deletion, pause billing. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedMember, seedStudio, userQuery, verifyAuthUser, type SeededStudio } from "./helpers/harness";
import { accepted, details, terms } from "./helpers/studio-offers";

afterAll(closePool);

const OPERATOR = { id: randomUUID(), email: "operator@example.test" };
const SECOND = { id: randomUUID(), email: "second@example.test" };
const by = (who = OPERATOR) => [who.id, who.email];
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
const call = async (sql: string, p: unknown[]) => (await adminTx(async (q) => { await q("set local role service_role"); return q("select " + sql + " as r", p); })).rows[0].r;
const close = (s: string, kind = "suspended", billing = "none", who = OPERATOR) => call("public.close_studio_access($1,$2,$3,'Test reason',$4,$5)", [s, kind, billing, ...by(who)]);
const reopen = (closure: string) => call("public.reopen_studio_access($1,'Settled',$2,$3)", [closure, ...by()]);
const remove = (s: string, kind: string, member: string) => call("public.remove_studio_member_by_hone($1,$2,$3,'Left the team',$4,$5)", [s, kind, member, ...by()]);
const impact = (s: string) => call("public.hone_studio_impact($1)", [s]);
let hour = 1;
const book = async (s: SeededStudio, practitioner = s.practitionerId) => (await one(
  `insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,status)
   select $1,$2,$3,t,t+interval '30 minutes',30,'confirmed' from (select date_trunc('hour',now())+make_interval(days=>30,hours=>$4) as t) x returning id`,
  [s.studioId, s.clientId, practitioner, hour++])).id as string;
const chart = (s: SeededStudio) => adminQuery("insert into public.sessions(studio_id,client_id,practitioner_id,modality) values ($1,$2,$3,'electrolysis')", [s.studioId, s.clientId, s.practitionerId]);
const desk = async (s: SeededStudio, active = true) => {
  const user = randomUUID(), id = randomUUID();
  await adminQuery("insert into auth.users(id,email) values($1,$2)", [user, user + "@example.test"]);
  await adminQuery("insert into public.studio_receptionists(id,studio_id,user_id,display_name,active,deactivated_at) values($1,$2,$3,'Test desk',$4,$5)", [id, s.studioId, user, active, active ? null : new Date()]);
  return { user, id };
};
const signIn = async (user: string) => adminQuery("insert into auth.sessions(id,user_id,created_at,updated_at) values($1,$2,now(),now())", [randomUUID(), user]);
const sessions = async (user: string) => Number((await one("select count(*) as n from auth.sessions where user_id=$1", [user])).n);
const active = async (studio: string) => (await adminQuery(`select id from public.practitioners where studio_id=$1 and active union all select id from public.studio_receptionists where studio_id=$1 and active`, [studio])).rows.map((r) => r.id).sort();
const marked = async (studio: string) => (await one("select hone_closed_at from public.studios where id=$1", [studio])).hone_closed_at;
const audited = async (studio: string) => (await adminQuery("select action, actor_email from public.admin_action_events where studio_id=$1 order by created_at, id", [studio])).rows.map((r) => r.action);

async function paid(plan: "solo" | "studio" = "solo") {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await one("select public.claim_hone_signup($1,$2,'Paid studio','Test owner','CA') as a", [user, plan])).a.id as string;
  await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,'initial_paid',now())", ["evt_" + user, attempt, user, plan, "cus_" + user, "sub_" + user, "in_" + user]);
  return { user, attempt, studio: (await one("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).studio_id as string, subscription: "sub_" + user };
}

describe("0632: a studio is closed and opened again", () => {
  it("stops the team, their sign-ins, new bookings and new charts, and keeps every record", async () => {
    const s = await seedStudio("closing");
    const member = await seedMember(s, "closing-member");
    const front = await desk(s);
    const left = await seedMember(s, "closing-left");
    await adminQuery("update public.practitioners set active=false where id=$1", [left.practitionerId]);
    const elsewhere = await seedStudio("elsewhere");
    await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Also here','also@example.test','practitioner',true)", [elsewhere.studioId, member.userId]);
    for (const user of [s.userId, member.userId, front.user]) await signIn(user);
    const visit = await book(s);
    expect((await userQuery(s.userId, "select id from public.clients where studio_id=$1", [s.studioId])).rowCount).toBe(1);

    const answer = await close(s.studioId);
    expect(answer.status).toBe("closed");
    expect(await active(s.studioId)).toEqual([]);
    expect(await marked(s.studioId)).toBeInstanceOf(Date);
    expect([await sessions(s.userId), await sessions(front.user), await sessions(member.userId)]).toEqual([0, 0, 1]);
    expect((await userQuery(s.userId, "select id from public.clients where studio_id=$1", [s.studioId])).rowCount).toBe(0);
    expect((await userQuery(member.userId, "select id from public.clients where studio_id=$1", [s.studioId])).rowCount).toBe(0);
    await expect(book(s)).rejects.toMatchObject({ code: "HN002" });
    await expect(chart(s)).rejects.toMatchObject({ code: "HN002" });
    expect(await one("select status from public.appointments where id=$1", [visit])).toEqual({ status: "confirmed" });
    expect(await call("public.closed_studio_of_person($1)", [front.user])).toBe("Harness closing");
    expect(await call("public.closed_studio_of_person($1)", [left.userId])).toBeNull();
    expect((await close(s.studioId)).status).toBe("already");

    expect(await reopen(answer.closure)).toBe("reopened");
    expect(await active(s.studioId)).toEqual([s.practitionerId, member.practitionerId, front.id].sort());
    expect(await marked(s.studioId)).toBeNull();
    expect(await reopen(answer.closure)).toBe("changed");
    await book(s);
    await chart(s);
    expect(await audited(s.studioId)).toEqual(["studio_suspended", "studio_reinstated"]);
  });

  it("nobody becomes active past the closing, and nobody can lift the mark", async () => {
    const s = await seedStudio("no-way-around");
    const { closure } = await close(s.studioId);
    await expect(adminQuery("update public.practitioners set active=true where id=$1", [s.practitionerId])).rejects.toMatchObject({ code: "HN002" });
    await expect(seedMember(s, "late")).rejects.toMatchObject({ code: "HN002" });
    await expect(desk(s)).rejects.toMatchObject({ code: "HN002" });
    await desk(s, false);
    await adminQuery("update public.studios set hone_closed_at=null where id=$1", [s.studioId]);
    expect(await marked(s.studioId)).toBeInstanceOf(Date);
    await reopen(closure);
    await adminQuery("update public.studios set hone_closed_at=now() where id=$1", [s.studioId]);
    expect(await marked(s.studioId)).toBeNull();
  });

  it("a person who is added at the same moment is stopped with the others or refused", async () => {
    const s = await seedStudio("same-moment");
    await Promise.allSettled([close(s.studioId), seedMember(s, "race-1"), seedMember(s, "race-2"), desk(s)]);
    expect(await active(s.studioId)).toEqual([]);
  });

  it("gives nobody a service back that the owner took away, and leaves every other row as it was", async () => {
    const s = await seedStudio("services");
    const member = await seedMember(s, "services-member");
    const left = await seedMember(s, "services-left");
    await adminQuery("insert into public.services(studio_id,name,modality,default_duration_minutes) select $1,n,'electrolysis',30 from unnest(array['One','Two','Three']) n", [s.studioId]);
    const rows = async () => (await adminQuery("select id, service_id, practitioner_id, created_at from public.service_practitioners where studio_id=$1 order by id", [s.studioId])).rows;
    expect((await rows()).length).toBeGreaterThanOrEqual(9);
    await adminQuery("delete from public.service_practitioners where practitioner_id=$1 and service_id=(select id from public.services where studio_id=$2 and name='Two')", [member.practitionerId, s.studioId]);
    await adminQuery("update public.practitioners set active=false where id=$1", [left.practitionerId]);
    const before = await rows();
    const { closure } = await close(s.studioId);
    expect(await rows()).toEqual(before);
    expect(await reopen(closure)).toBe("reopened");
    expect(await rows()).toEqual(before);
    expect(await active(s.studioId)).toEqual([s.practitionerId, member.practitionerId].sort());
  });

  it("someone without any service comes back without any", async () => {
    const s = await seedStudio("no-services");
    await adminQuery("insert into public.services(studio_id,name,modality,default_duration_minutes) values ($1,'One','electrolysis',30)", [s.studioId]);
    await adminQuery("delete from public.service_practitioners where studio_id=$1", [s.studioId]);
    const { closure } = await close(s.studioId);
    expect(await reopen(closure)).toBe("reopened");
    expect(Number((await one("select count(*) as n from public.service_practitioners where studio_id=$1", [s.studioId])).n)).toBe(0);
  });

  it("says why when the front desk has no room any more, and the studio stays closed", async () => {
    const s = await seedStudio("front-desk");
    const front = await desk(s);
    const { closure } = await close(s.studioId);
    const still = async () => { expect(await active(s.studioId)).toEqual([]); expect(await marked(s.studioId)).toBeInstanceOf(Date); };
    await adminQuery("update public.studio_front_desk_seats set revoked_at=now(), revoked_by_admin='fixture@harness.local', revoke_reason='Test' where studio_id=$1", [s.studioId]);
    expect(await reopen(closure)).toBe("front_desk_seat_limit_reached");
    await still();
    await adminQuery("delete from public.platform_rollout_studios where rollout_key='front_desk' and studio_id=$1", [s.studioId]);
    expect(await reopen(closure)).toBe("front_desk_not_enabled");
    await still();
    expect(await remove(s.studioId, "receptionist", front.id)).toBe("removed");
    expect(await reopen(closure)).toBe("reopened");
    expect(await active(s.studioId)).toEqual([s.practitionerId]);
  });

  it("says so when the plan has fewer seats now, and one person less makes it fit", async () => {
    const { studio, user } = await accepted(details(), { terms: terms({ plan: "solo", practitioner_limit: 2, receptionist_limit: 0, list_price_minor: 4900 }) });
    const owner = (await one("select id from public.practitioners where studio_id=$1 and user_id=$2", [studio, user])).id as string;
    const member = await seedMember({ studioId: studio } as SeededStudio, "fewer-seats");
    const { closure } = await close(studio);
    // The guard on the terms is off for this one statement, which no app role can do.
    await adminTx(async (q) => {
      await q("alter table public.hone_studio_agreements disable trigger hone_studio_agreements_guard");
      await q("update public.hone_studio_agreements set practitioner_limit=1 where studio_id=$1 and state='accepted'", [studio]);
      await q("alter table public.hone_studio_agreements enable trigger hone_studio_agreements_guard");
    });
    expect(await reopen(closure)).toBe("seats_do_not_fit");
    expect(await active(studio)).toEqual([]);
    expect(await marked(studio)).toBeInstanceOf(Date);
    expect(await remove(studio, "practitioner", member.practitionerId)).toBe("removed");
    expect(await reopen(closure)).toBe("reopened");
    expect(await active(studio)).toEqual([owner]);
  });

  it("archives a suspended studio and still knows who was there", async () => {
    const s = await seedStudio("archive");
    const first = await close(s.studioId);
    const second = await close(s.studioId, "archived");
    expect(second.status).toBe("closed");
    expect((await close(s.studioId, "suspended")).status).toBe("already");
    expect(await reopen(first.closure)).toBe("changed");
    expect(await reopen(second.closure)).toBe("reopened");
    expect(await active(s.studioId)).toEqual([s.practitionerId]);
  });

  it("a paying studio needs a decision about billing, and one without a subscription has none to make", async () => {
    const p = await paid();
    const s = await seedStudio("free");
    expect((await close(p.studio, "suspended", "none")).status).toBe("choose_billing");
    expect((await close(s.studioId, "suspended", "continue")).status).toBe("choose_billing");
    expect((await close(p.studio, "suspended", "continue")).status).toBe("closed");
    expect(await one("select state, canceled_at from public.hone_signup_attempts where id=$1", [p.attempt])).toEqual({ state: "paid", canceled_at: null });
  });

  it("counts what a decision touches", async () => {
    const s = await seedStudio("impact");
    await book(s);
    await adminQuery("update public.studios set send_24h_reminders=true, send_2h_reminders=false, send_24h_sms_reminders=true, send_2h_sms_reminders=false where id=$1", [s.studioId]);
    expect(await impact(s.studioId)).toEqual({ team: 1, appointments: 1, reminders: 2, clients: 1, charts: 0, unpaid_invoices: 0, subscription_runs: false });
  });
});

describe("0632: one person is taken out", () => {
  it("never the last owner, never someone with booked visits, and it cannot come back with the studio", async () => {
    const s = await seedStudio("people");
    const member = await seedMember(s, "people-member");
    const front = await desk(s);
    expect(await remove(s.studioId, "practitioner", s.practitionerId)).toBe("last_owner");
    const visit = await book(s, member.practitionerId);
    expect(await remove(s.studioId, "practitioner", member.practitionerId)).toBe("has_future_appointments");
    await adminQuery("update public.appointments set status='cancelled' where id=$1", [visit]);
    expect(await remove(s.studioId, "receptionist", front.id)).toBe("removed");
    const { closure } = await close(s.studioId);
    expect(await remove(s.studioId, "practitioner", s.practitionerId)).toBe("last_owner");
    expect(await remove(s.studioId, "practitioner", member.practitionerId)).toBe("removed");
    expect(await remove(s.studioId, "practitioner", member.practitionerId)).toBe("already");
    await reopen(closure);
    expect(await active(s.studioId)).toEqual([s.practitionerId]);
    expect(await remove((await seedStudio("other")).studioId, "practitioner", s.practitionerId)).toBe("not_found");
  });

  it("one of two owners can go, and two owners removed at once leave one", async () => {
    const s = await seedStudio("two-owners");
    const second = await seedMember(s, "owner-two");
    await adminQuery("update public.practitioners set role='owner' where id=$1", [second.practitionerId]);
    const both = await Promise.all([remove(s.studioId, "practitioner", s.practitionerId), remove(s.studioId, "practitioner", second.practitionerId)]);
    expect(both.sort()).toEqual(["last_owner", "removed"]);
    expect(await active(s.studioId)).toHaveLength(1);
  });
});

describe("0632: a request for deletion", () => {
  const ask = (s: string, keep = "2099-01-01") => call("public.request_studio_deletion($1,'Owner asked',$2,'Kept for tax law',$3,$4)", [s, keep, ...by()]);
  const decide = (id: string, decision: string, who = SECOND) => call("public.decide_studio_deletion($1,$2,'Checked',$3,$4)", [id, decision, ...by(who)]);
  const request = async (s: string) => (await one("select id from public.hone_studio_deletion_requests where studio_id=$1 order by requested_at desc limit 1", [s])).id as string;

  it("needs a second person and an archived studio without obligations, and deletes nothing", async () => {
    const s = await seedStudio("deletion");
    const visit = await book(s);
    expect(await ask(s.studioId, "2020-01-01")).toBe("keep_until_past");
    expect(await ask(s.studioId)).toBe("requested");
    expect(await ask(s.studioId)).toBe("already");
    const id = await request(s.studioId);
    expect(await decide(id, "approved", OPERATOR)).toBe("needs_second_person");
    expect(await decide(id, "approved")).toBe("archive_first");
    const { closure } = await close(s.studioId, "archived");
    expect(await decide(id, "approved")).toBe("open_obligations");
    await adminQuery("update public.appointments set status='cancelled' where id=$1", [visit]);
    expect(await decide(id, "approved")).toBe("approved");
    expect(await reopen(closure)).toBe("deletion_approved");
    expect(Number((await one("select count(*) as n from public.clients where studio_id=$1", [s.studioId])).n)).toBe(1);
    expect(await decide(id, "withdrawn", OPERATOR)).toBe("withdrawn");
    expect(await reopen(closure)).toBe("reopened");
    expect(await ask(s.studioId)).toBe("requested");
    expect(await decide(await request(s.studioId), "declined")).toBe("declined");
  });
});

describe("0632: a pause of billing", () => {
  const ask = (p: { studio: string; subscription: string }) => call("public.ask_billing_pause($1,$2,false,'Owner on leave',$3,$4)", [p.studio, p.subscription, ...by()]);
  const settle = (id: string, result: string) => call("public.settle_billing_pause($1,$2,null,$3,$4)", [id, result, ...by()]);

  it("is asked once, settled in order, and shows in the history as paused", async () => {
    const p = await paid();
    const other = await seedStudio("no-subscription");
    expect((await ask({ studio: other.studioId, subscription: "sub_none" })).status).toBe("no_subscription");
    const [a, b] = await Promise.all([ask(p), ask(p)]);
    expect(a).toEqual(b);
    expect(await settle(a.pause, "ended")).toBe("changed");
    expect(await settle(a.pause, "paused")).toBe("paused");
    expect((await ask(p)).status).toBe("already");
    const compare = () => call("public.sync_hone_subscription_changes($1)", [JSON.stringify({ solo: 4900, studio: 9900 })]);
    const states = async () => (await adminQuery("select state from public.hone_subscription_changes where studio_id=$1 order by id", [p.studio])).rows.map((r) => r.state);
    await compare();
    expect((await states()).at(-1)).toBe("paused");
    for (const step of ["resuming", "paused", "resuming", "ended"]) expect(await settle(a.pause, step)).toBe(step);
    await compare();
    expect((await states()).at(-1)).toBe("active");
    expect((await ask(p)).status).toBe("asked");
  });

  it("a pause that Stripe refused is closed and can be asked again", async () => {
    const p = await paid();
    const first = await ask(p);
    expect(await settle(first.pause, "failed")).toBe("failed");
    expect((await ask(p)).pause).not.toBe(first.pause);
  });
});

describe("0632: rights and the way back", () => {
  it("only the server calls the commands, and even it writes no table directly", async () => {
    const id = randomUUID();
    const calls = [`hone_studio_impact('${id}')`, `closed_studio_of_person('${id}')`, `close_studio_access('${id}','suspended','none','x','${id}','a@example.test')`, `reopen_studio_access('${id}','x','${id}','a@example.test')`,
      `remove_studio_member_by_hone('${id}','practitioner','${id}','x','${id}','a@example.test')`, `request_studio_deletion('${id}','x','2099-01-01','x','${id}','a@example.test')`,
      `decide_studio_deletion('${id}','declined','x','${id}','a@example.test')`, `ask_billing_pause('${id}','sub_x',false,'x','${id}','a@example.test')`,
      `settle_billing_pause('${id}','failed','x','${id}','a@example.test')`, "keep_hone_sample_state('issue_state','x','{}')"];
    for (const role of ["anon", "authenticated"] as const) for (const c of calls) await expect(asRole(role, (q) => q("select public." + c)), role + c).rejects.toThrow(/permission denied/);
    for (const c of calls) await asRole("service_role", (q) => q("select public." + c));
    for (const table of ["hone_studio_closures", "hone_studio_closure_members", "hone_studio_deletion_requests", "hone_billing_pauses"]) {
      await expect(asRole("authenticated", (q) => q("select * from public." + table)), table).rejects.toThrow(/permission denied/);
      await expect(asRole("service_role", (q) => q("delete from public." + table)), table).rejects.toThrow(/permission denied/);
    }
  });

  it("the way back stops while a studio is closed", async () => {
    const s = await seedStudio("way-back");
    const { closure } = await close(s.studioId);
    const down = readFileSync("supabase/rollbacks/0632_studio_access_controls.down.sql", "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
    await expect(adminTx((q) => q(down))).rejects.toThrow(/reinstate every closed studio first/);
    await reopen(closure);
  });
});
