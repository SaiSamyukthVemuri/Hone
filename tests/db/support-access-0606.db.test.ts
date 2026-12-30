// 0606: a Hone operator sees a part of a studio only while its owner allows it, and every look is written down. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedMember, seedStudio, userQuery, type SeededStudio, type UserQuery } from "./helpers/harness";
import { OPERATOR } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
const OTHER = ["00000000-0000-4000-8000-00000000a0b2", "second@harness.local"];
const ALL = ["schedule", "settings", "messages"];
/** The app's server role, kept on success: asRole always rolls back. */
const server = (sql: string, p: unknown[]) => adminTx(async (q) => { await q("set local role service_role"); return (await q(sql, p)).rows[0].r; });
const ask = (s: SeededStudio, parts = ALL, minutes = 30, reason = "The booking page shows no free times") =>
  server("select public.request_support_access($1,$2,$3,$4,$5,$6) as r", [s.studioId, reason, parts, minutes, ...op]);
const look = (studio: string, session: string, part: string, who = op) => server("select public.open_support_part($1,$2,$3,$4,$5) as r", [studio, session, part, ...who]);
const end = (studio: string, session: string) => server("select public.stop_support_access($1,$2,$3,$4) as r", [studio, session, ...op]);
const mine = async (user: string, sql: string, p: unknown[]) => (await userQuery(user, sql, p)).rows[0]?.r;
const answer = (user: string, studio: string, session: string, yes: boolean) => mine(user, "select public.answer_support_request($1,$2,$3) as r", [studio, session, yes]);
const stop = (user: string, studio: string, session: string) => mine(user, "select public.stop_my_support_access($1,$2) as r", [studio, session]);
const history = (user: string, studio: string, before: string | null = null) => mine(user, "select public.my_support_sessions($1,$2) as r", [studio, before]);
const notice = (user: string, studio: string) => mine(user, "select public.my_support_notice($1) as r", [studio]);
const views = async (session: string) => (await adminQuery("select part from public.hone_support_views where session_id=$1 order by viewed_at, id", [session])).rows.map((r) => r.part);

/** Lets time pass for one request: the guard is off for this statement, which no app role can do. */
async function pass(session: string, minutes: number) {
  await adminQuery("alter table public.hone_support_sessions disable trigger hone_support_sessions_guard");
  try {
    await adminQuery("update public.hone_support_sessions set asked_at=asked_at-d, answer_by=answer_by-d, answered_at=answered_at-d, ends_at=ends_at-d from (select make_interval(mins=>$2) as d) x where id=$1", [session, minutes]);
  } finally {
    await adminQuery("alter table public.hone_support_sessions enable trigger hone_support_sessions_guard");
  }
}
const audit = async (studio: string) => (await adminQuery("select actor_email, actor_role, source, action, outcome, target_id, metadata from public.admin_action_events where studio_id=$1 and target_type='support_access' order by created_at, id", [studio])).rows;
const address = async (user: string) => (await adminQuery("select email from auth.users where id=$1", [user])).rows[0].email as string;
/** Waits until another connection hangs on a lock with this command. */
async function hangs(command: string) {
  for (let i = 0; i < 100; i++) {
    if ((await adminQuery("select 1 from pg_stat_activity where wait_event_type='Lock' and query like $1 and pid<>pg_backend_pid()", ["%" + command + "%"])).rowCount) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(command + " did not wait");
}
async function allowed(tag: string, parts = ALL, minutes = 30) {
  const s = await seedStudio(tag);
  const { id } = await ask(s, parts, minutes);
  expect(await answer(s.userId, s.studioId, id, true)).toEqual({ status: "allowed" });
  return { s, id: id as string };
}

describe("0606: before the owner's yes", () => {
  it("a request opens nothing, and the owner sees it", async () => {
    const s = await seedStudio("support-ask");
    const asked = await ask(s, ["schedule"]);
    expect(asked.status).toBe("asked");
    for (const part of ALL) expect(await look(s.studioId, asked.id, part)).toEqual({ status: "waiting" });
    expect(await views(asked.id)).toEqual([]);
    expect(await notice(s.userId, s.studioId)).toEqual({ state: "waiting", ends_at: null });
    expect((await history(s.userId, s.studioId))[0]).toMatchObject({ answered_by: null, stopped_by: null });
    expect(await history(s.userId, s.studioId)).toMatchObject([{ id: asked.id, state: "waiting", operator: OPERATOR.email, parts: ["schedule"], minutes: 30, ends_at: null, views: [] }]);
    expect(await ask(s)).toEqual({ status: "already" });
    expect(await audit(s.studioId)).toEqual([{ actor_email: OPERATOR.email, actor_role: "admin", source: "admin", action: "support_access_requested", outcome: "succeeded", target_id: asked.id, metadata: { parts: ["schedule"], minutes: 30 } }]);
  });

  it("a refused request stays closed and cannot be allowed afterwards", async () => {
    const s = await seedStudio("support-refuse");
    const { id } = await ask(s);
    expect(await answer(s.userId, s.studioId, id, false)).toEqual({ status: "refused" });
    expect(await answer(s.userId, s.studioId, id, true)).toEqual({ status: "changed" });
    expect(await look(s.studioId, id, "schedule")).toEqual({ status: "refused" });
    expect((await notice(s.userId, s.studioId)) ?? null).toBeNull();
    expect((await ask(s)).status).toBe("asked");
  });

  it("nobody answers for 7 days: it ends and can no longer be allowed", async () => {
    const s = await seedStudio("support-late");
    const { id } = await ask(s);
    await pass(id, 7 * 1440);
    expect(await answer(s.userId, s.studioId, id, true)).toEqual({ status: "changed" });
    expect(await look(s.studioId, id, "schedule")).toEqual({ status: "unanswered" });
  });

  it("Hone can take a request back", async () => {
    const s = await seedStudio("support-back");
    const { id } = await ask(s);
    expect(await end(s.studioId, id)).toEqual({ status: "stopped" });
    expect(await answer(s.userId, s.studioId, id, true)).toEqual({ status: "changed" });
    expect((await history(s.userId, s.studioId))[0]).toMatchObject({ state: "withdrawn", stopped_side: "hone" });
  });

  it("only known parts and lengths, a reason, and a studio whose owner can sign in", async () => {
    const s = await seedStudio("support-input");
    for (const bad of [() => ask(s, ["clients"]), () => ask(s, ["schedule", "charts"]), () => ask(s, []), () => ask(s, ALL, 60), () => ask(s, ALL, 30, "   short   ")]) {
      await expect(bad()).rejects.toMatchObject({ code: expect.stringMatching(/^23/) });
    }
    const empty = randomUUID();
    await adminQuery("insert into public.studios(id,name,owner_email) values($1,'Harness no owner','nobody@harness.local')", [empty]);
    expect(await ask({ ...s, studioId: empty })).toEqual({ status: "no_owner" });
  });
});

describe("0606: who answered", () => {
  it("allow, refuse, stop and take back each name the person, in the history and in the audit list", async () => {
    const s = await seedStudio("support-who");
    const owner = await address(s.userId);
    const first = (await ask(s)).id;
    await answer(s.userId, s.studioId, first, false);
    const second = (await ask(s)).id;
    await answer(s.userId, s.studioId, second, true);
    await stop(s.userId, s.studioId, second);
    const third = (await ask(s)).id;
    await answer(s.userId, s.studioId, third, true);
    await end(s.studioId, third);
    const fourth = (await ask(s)).id;
    await end(s.studioId, fourth);
    const rows = await history(s.userId, s.studioId);
    expect(rows.map((r: Record<string, unknown>) => [r.id, r.state, r.answered_by, r.stopped_by, r.stopped_side])).toEqual([
      [fourth, "withdrawn", null, OPERATOR.email, "hone"], [third, "stopped", owner, OPERATOR.email, "hone"],
      [second, "stopped", owner, owner, "studio"], [first, "refused", owner, null, null],
    ]);
    expect(await server("select public.hone_support_history($1) as r", [s.studioId])).toEqual(rows);
    const events = (await audit(s.studioId)).filter((e) => e.action !== "support_access_requested");
    expect(events.map((e) => [e.target_id, e.action, e.actor_email, e.actor_role, e.source, e.outcome])).toEqual([
      [first, "support_access_refused", owner, "owner", "studio", "succeeded"], [second, "support_access_allowed", owner, "owner", "studio", "succeeded"],
      [second, "support_access_stopped", owner, "owner", "studio", "succeeded"], [third, "support_access_allowed", owner, "owner", "studio", "succeeded"],
      [third, "support_access_stopped", OPERATOR.email, "admin", "admin", "succeeded"], [fourth, "support_access_withdrawn", OPERATOR.email, "admin", "admin", "succeeded"],
    ]);
  });

  it("an answer that changes nothing leaves no trace in the audit list", async () => {
    const { s, id } = await allowed("support-quiet");
    const before = await audit(s.studioId);
    expect(await answer(s.userId, s.studioId, id, false)).toEqual({ status: "changed" });
    expect(await answer((await seedStudio("support-quiet-other")).userId, s.studioId, id, true)).toEqual({ status: "not_owner" });
    expect(await audit(s.studioId)).toEqual(before);
  });

  it("an operator who owns the studio cannot answer their own request; another owner can", async () => {
    const s = await seedStudio("support-self");
    const second = await seedMember(s, "support-self-second");
    await adminQuery("update public.practitioners set role='owner' where id=$1", [second.practitionerId]);
    const self = [s.userId, await address(s.userId)];
    const asked = await server("select public.request_support_access($1,'A long enough reason',array['schedule'],30,$2,$3) as r", [s.studioId, ...self]);
    expect(asked.status).toBe("asked");
    for (const yes of [true, false]) expect(await answer(s.userId, s.studioId, asked.id, yes)).toEqual({ status: "own_request" });
    expect(await look(s.studioId, asked.id, "schedule", self)).toEqual({ status: "waiting" });
    expect(await answer(second.userId, s.studioId, asked.id, true)).toEqual({ status: "allowed" });
    expect((await look(s.studioId, asked.id, "schedule", self)).status).toBe("open");
  });

  it("an operator who is the only owner cannot ask at all, because nobody else could answer", async () => {
    const s = await seedStudio("support-alone");
    expect(await server("select public.request_support_access($1,'A long enough reason',array['schedule'],30,$2,$3) as r", [s.studioId, s.userId, await address(s.userId)])).toEqual({ status: "no_owner" });
  });
});

describe("0606: Stop and a read at the same time", () => {
  it("Stop waits for a read that has begun, and nothing opens after it", async () => {
    const { s, id } = await allowed("support-race-read");
    let stopping: Promise<unknown> = Promise.resolve();
    await adminTx(async (q) => {
      expect((await q("select public.open_support_part($1,$2,'schedule',$3,$4) as r", [s.studioId, id, ...op])).rows[0].r.status).toBe("open");
      stopping = stop(s.userId, s.studioId, id);
      await hangs("stop_my_support_access");
    });
    expect(await stopping).toEqual({ status: "stopped" });
    expect(await look(s.studioId, id, "schedule")).toEqual({ status: "stopped" });
    expect(await views(id)).toEqual(["schedule"]);
  });

  it("a read that comes during Stop waits and then gets nothing", async () => {
    const { s, id } = await allowed("support-race-stop");
    let reading: Promise<unknown> = Promise.resolve();
    await adminTx(async (q) => {
      expect((await q("select public.stop_support_access($1,$2,$3,$4) as r", [s.studioId, id, ...op])).rows[0].r).toEqual({ status: "stopped" });
      reading = look(s.studioId, id, "schedule");
      await hangs("open_support_part");
    });
    expect(await reading).toEqual({ status: "stopped" });
    expect(await views(id)).toEqual([]);
  });
});

describe("0606: while it is open", () => {
  it("shows the allowed parts, writes down each look, and no other part opens", async () => {
    const { s, id } = await allowed("support-open", ["schedule", "messages"]);
    expect(await look(s.studioId, id, "schedule")).toMatchObject({ status: "open", timezone: expect.any(String), data: { rows: expect.any(Array) } });
    expect(await look(s.studioId, id, "messages")).toMatchObject({ status: "open" });
    expect(await look(s.studioId, id, "schedule")).toMatchObject({ status: "open" });
    for (const part of ["settings", "clients", "charts", ""]) expect(await look(s.studioId, id, part)).toEqual({ status: "part_not_allowed" });
    expect((await views(id)).sort()).toEqual(["messages", "schedule", "schedule"]);
    const [row] = await history(s.userId, s.studioId);
    expect(row.views.map((v: { part: string }) => v.part).sort()).toEqual(["messages", "schedule", "schedule"]);
    expect(Date.parse(row.ends_at) - Date.parse(row.answered_at)).toBe(30 * 60_000);
    expect(await notice(s.userId, s.studioId)).toMatchObject({ state: "open", ends_at: row.ends_at });
  });

  it("no part names a client or carries an id, a note or a recipient", async () => {
    const { s, id } = await allowed("support-private");
    const [secret, note] = ["Secret Person " + randomUUID().slice(0, 6), "note " + randomUUID()];
    await adminQuery("update public.clients set name=$2, email='secret@example.test' where id=$1", [s.clientId, secret]);
    const service = (await adminQuery("insert into public.services(studio_id,name,price_cents) values($1,'Example service',8000) returning id", [s.studioId])).rows[0].id;
    const visit = (await adminQuery(`insert into public.appointments(studio_id,client_id,practitioner_id,service_id,starts_at,ends_at,duration_minutes,status,notes)
      values($1,$2,$3,$4,now()+interval '1 day',now()+interval '1 day 30 minutes',30,'confirmed',$5) returning id`, [s.studioId, s.clientId, s.practitionerId, service, note])).rows[0].id;
    await adminQuery("insert into public.email_outbound_messages(studio_id,purpose,appointment_id,status,skip_reason) values($1,'appointment_confirmation',$2,'skipped','no_email_address')", [s.studioId, visit]);
    const parts = { schedule: await look(s.studioId, id, "schedule"), settings: await look(s.studioId, id, "settings"), messages: await look(s.studioId, id, "messages") };
    expect(parts.schedule.data.rows.map((r: object) => Object.keys(r).sort())).toEqual([["ends_at", "practitioner", "starts_at", "status"]]);
    expect(parts.schedule.data.rows[0]).toMatchObject({ status: "confirmed" });
    expect(JSON.stringify(parts.schedule)).not.toContain("Example service");
    expect(parts.messages.data.rows.map((r: object) => Object.keys(r).sort())).toEqual([["channel", "created_at", "purpose", "skip_reason", "status"]]);
    expect(parts.settings.data.services).toMatchObject([{ name: "Example service", price_cents: 8000 }]);
    for (const hidden of [secret, note, "secret@example.test", s.clientId, visit, service, s.practitionerId, s.userId]) expect(JSON.stringify(parts)).not.toContain(hidden);
  });

  it("changes nothing but the list of looks", async () => {
    const { s, id } = await allowed("support-write");
    const undone = new Error("undone");
    // Constraint: this view also counts what the same connection did a moment ago, so only the difference is this access's own.
    const counts = async (q: UserQuery) => new Map((await q("select relid::regclass::text as name, n_tup_ins::int as added, n_tup_upd::int as updated, n_tup_del::int as deleted from pg_stat_xact_user_tables")).rows.map((r) => [r.name as string, [r.added, r.updated, r.deleted] as number[]]));
    await expect(adminTx(async (q) => {
      const before = await counts(q);
      for (const part of ALL) expect((await q("select public.open_support_part($1,$2,$3,$4,$5) as r", [s.studioId, id, part, ...op])).rows[0].r.status).toBe("open");
      const changed = [...(await counts(q))].map(([name, now]) => [name, now.map((n, i) => n - (before.get(name)?.[i] ?? 0))] as const).filter(([, by]) => by.some((n) => n !== 0));
      expect(changed).toEqual([["hone_support_views", [3, 0, 0]]]);
      throw undone;
    })).rejects.toBe(undone);
  });

  it("another studio's page, another operator and an unknown request get nothing", async () => {
    const { s, id } = await allowed("support-one");
    const other = await seedStudio("support-two");
    expect(await look(other.studioId, id, "schedule")).toEqual({ status: "not_found" });
    expect(await look(s.studioId, randomUUID(), "schedule")).toEqual({ status: "not_found" });
    expect(await look(s.studioId, id, "schedule", OTHER)).toEqual({ status: "other_operator" });
    expect(await end(other.studioId, id)).toEqual({ status: "changed" });
    expect(await answer(other.userId, s.studioId, id, true)).toEqual({ status: "not_owner" });
    expect(await answer(other.userId, other.studioId, id, true)).toEqual({ status: "changed" });
    expect(await stop(other.userId, other.studioId, id)).toEqual({ status: "changed" });
    expect(await views(id)).toEqual([]);
  });
});

describe("0606: after it", () => {
  it("Stop by the owner closes it at once", async () => {
    const { s, id } = await allowed("support-stop");
    expect((await look(s.studioId, id, "schedule")).status).toBe("open");
    expect(await stop(s.userId, s.studioId, id)).toEqual({ status: "stopped" });
    for (const part of ALL) expect(await look(s.studioId, id, part)).toEqual({ status: "stopped" });
    expect(await stop(s.userId, s.studioId, id)).toEqual({ status: "changed" });
    expect(await views(id)).toEqual(["schedule"]);
    expect((await history(s.userId, s.studioId))[0]).toMatchObject({ state: "stopped", stopped_side: "studio" });
  });

  it("Hone can end it early", async () => {
    const { s, id } = await allowed("support-early");
    expect(await end(s.studioId, id)).toEqual({ status: "stopped" });
    expect(await look(s.studioId, id, "settings")).toEqual({ status: "stopped" });
  });

  it.each([30, 120, 1440])("%i minutes: open just before the end, closed at the end, with no job", async (minutes) => {
    const { s, id } = await allowed("support-end-" + minutes, ALL, minutes);
    await pass(id, minutes - 1);
    expect((await look(s.studioId, id, "schedule")).status).toBe("open");
    await pass(id, 1);
    expect(await look(s.studioId, id, "schedule")).toEqual({ status: "ended" });
    expect((await notice(s.userId, s.studioId)) ?? null).toBeNull();
    expect((await ask(s)).status).toBe("asked");
  });
});

describe("0606: who may do what", () => {
  it("a colleague and a stranger can neither read, allow nor stop", async () => {
    const { s, id } = await allowed("support-people");
    const colleague = await seedMember(s, "support-colleague");
    const stranger = await seedStudio("support-stranger");
    for (const user of [colleague.userId, stranger.userId]) {
      expect((await history(user, s.studioId)) ?? null).toBeNull();
      expect((await notice(user, s.studioId)) ?? null).toBeNull();
      expect(await answer(user, s.studioId, id, true)).toEqual({ status: "not_owner" });
      expect(await stop(user, s.studioId, id)).toEqual({ status: "not_owner" });
    }
  });

  it("an owner cannot call the operator's commands, the server cannot answer for an owner, and no role touches the tables", async () => {
    const { s, id } = await allowed("support-roles");
    const operator: [string, unknown[]][] = [
      ["select public.request_support_access($1,'A long enough reason',array['schedule'],30,$2,$3)", [s.studioId, ...op]],
      ["select public.stop_support_access($1,$2,$3,$4)", [s.studioId, id, ...op]],
      ["select public.open_support_part($1,$2,'schedule',$3,$4)", [s.studioId, id, ...op]],
      ["select public.hone_support_history($1)", [s.studioId]],
    ];
    const owner: [string, unknown[]][] = [
      ["select public.answer_support_request($1,$2,true)", [s.studioId, id]], ["select public.stop_my_support_access($1,$2)", [s.studioId, id]],
      ["select public.my_support_sessions($1)", [s.studioId]], ["select public.my_support_notice($1)", [s.studioId]],
    ];
    const tables: [string, unknown[]][] = [
      ["select 1 from public.hone_support_sessions where id=$1", [id]], ["update public.hone_support_sessions set reason='Something else' where id=$1", [id]],
      ["delete from public.hone_support_sessions where id=$1", [id]], ["select 1 from public.hone_support_views where session_id=$1", [id]],
      ["insert into public.hone_support_views(session_id,part) values($1,'schedule')", [id]], ["delete from public.hone_support_views where session_id=$1", [id]],
    ];
    for (const [sql, p] of [...operator, ...tables]) await expect(userQuery(s.userId, sql, p)).rejects.toMatchObject({ code: "42501" });
    for (const [sql, p] of [...owner, ...tables]) await expect(asRole("service_role", (q) => q(sql, p))).rejects.toMatchObject({ code: "42501" });
    for (const [sql, p] of [...operator, ...owner, ...tables]) await expect(asRole("anon", (q) => q(sql, p))).rejects.toMatchObject({ code: "42501" });
  });

  it("not even the database owner changes or deletes the record", async () => {
    const { s, id } = await allowed("support-record");
    await look(s.studioId, id, "schedule");
    await stop(s.userId, s.studioId, id);
    for (const change of ["reason='Another reason'", "parts=array['schedule']", "ends_at=ends_at+interval '1 day'", "answer='refused'", "stopped_at=null,stopped_by=null,stopped_side=null", "operator_id=gen_random_uuid()"]) {
      await expect(adminQuery(`update public.hone_support_sessions set ${change} where id=$1`, [id])).rejects.toMatchObject({ code: "23514" });
    }
    await expect(adminQuery("delete from public.hone_support_sessions where id=$1", [id])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery("update public.hone_support_views set part='settings' where session_id=$1", [id])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery("delete from public.hone_support_views where session_id=$1", [id])).rejects.toMatchObject({ code: "23514" });
    for (const table of ["hone_support_views", "hone_support_views, public.hone_support_sessions"]) await expect(adminQuery("truncate public." + table)).rejects.toMatchObject({ code: "23514" });
    expect((await adminQuery("select bool_and(relrowsecurity) as on from pg_class where oid in ('public.hone_support_sessions'::regclass,'public.hone_support_views'::regclass)")).rows[0].on).toBe(true);
  });

  it("the history has every request, 20 at a time and one more as the sign that there is more", async () => {
    const s = await seedStudio("support-long");
    for (let i = 0; i < 23; i++) expect(await end(s.studioId, (await ask(s)).id)).toEqual({ status: "stopped" });
    const first = await history(s.userId, s.studioId);
    expect(first).toHaveLength(21);
    const rest = await history(s.userId, s.studioId, first[19].asked_at);
    expect(rest).toHaveLength(3);
    expect(new Set([...first.slice(0, 20), ...rest].map((r: { id: string }) => r.id)).size).toBe(23);
  });
});

describe("0606: the way back", () => {
  const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
  const DOWN = "supabase/rollbacks/0606_support_access.down.sql", UP = "supabase/migrations/0606_support_access.sql";
  const objects = async (q: UserQuery) => (await q(`select oid::regprocedure::text as name, md5(pg_get_functiondef(oid)) as body, proacl::text as grants from pg_proc where pronamespace='public'::regnamespace and prokind='f'
    union all select c.oid::regclass::text, c.relkind::text, c.relacl::text from pg_class c where c.relnamespace='public'::regnamespace order by 1`)).rows;

  it("refuses while a request exists", async () => {
    await ask(await seedStudio("support-down"));
    await expect(adminTx((q) => q(inTransaction(DOWN)))).rejects.toMatchObject({ code: "23514" });
  });

  it("waits for a request that is being written, then refuses", async () => {
    const s = await seedStudio("support-down-race");
    let down: Promise<unknown> = Promise.resolve();
    await adminTx(async (q) => {
      await q("select public.request_support_access($1,'A long enough reason',array['schedule'],30,$2,$3)", [s.studioId, ...op]);
      down = adminTx((d) => d(inTransaction(DOWN))).then(() => "gone", (error: { code: string }) => error.code);
      await hangs("0606 down");
    });
    expect(await down).toBe("23514");
  });

  it("removes only its own objects, and up again gives the same", async () => {
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      await q("alter table public.hone_support_views disable trigger user; alter table public.hone_support_sessions disable trigger user; delete from public.hone_support_views; delete from public.hone_support_sessions; alter table public.hone_support_views enable trigger user; alter table public.hone_support_sessions enable trigger user;");
      const before = await objects(q);
      await q(inTransaction(DOWN));
      // The separate 0635 admin list must survive 0606 down with its exact body and grants.
      const list = "hone_support_overview(text,integer)";
      expect(before.filter((o) => o.name === list)).toHaveLength(1);
      expect(await objects(q)).toEqual(before.filter((o) => o.name === list ||
        !/hone_support|my_support|open_support_part|support_(access|request)/.test(o.name)));
      await q(inTransaction(UP));
      expect(await objects(q)).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});
