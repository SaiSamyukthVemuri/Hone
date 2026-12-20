import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, adminTx, asRole, asUser, closePool, resolveLocalDbUrl, seedMember, seedSession, seedStudio, type SeededStudio } from "./helpers/harness";

let s: SeededStudio;
let sessionId: string;
let blockId: string;

async function complete(userId: string, id = sessionId) {
  return asUser(userId, (q) => q(`select public.complete_session_chart($1) as completed_at`, [id]));
}
async function reopen(userId: string, reason: string | null, id = sessionId) {
  return asUser(userId, (q) => q(`select public.reopen_session_chart($1, $2)`, [id, reason]));
}
async function state(id = sessionId) {
  const r = await adminQuery(
    `select chart_completed_at, chart_completed_by, chart_completion_tracked from public.sessions where id = $1`,
    [id],
  );
  return r.rows[0] as { chart_completed_at: Date | null; chart_completed_by: string | null; chart_completion_tracked: boolean };
}
async function events(id = sessionId) {
  const r = await adminQuery(
    `select kind, actor_practitioner_id, reason from public.session_chart_events where session_id = $1 order by created_at, id`,
    [id],
  );
  return r.rows as Array<{ kind: string; actor_practitioner_id: string | null; reason: string | null }>;
}
async function completedAppointment(): Promise<string> {
  const appointmentId = randomUUID();
  const serviceId = randomUUID();
  await adminQuery(`insert into public.services (id, studio_id, name, price_cents) values ($1,$2,$3,5000)`, [serviceId, s.studioId, `Svc ${serviceId.slice(0, 6)}`]);
  await adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, practitioner_id, service_id, status, starts_at, ends_at, blocked_ends_at, duration_minutes, buffer_minutes_snapshot)
     values ($1,$2,$3,$4,$5,'completed', now() - interval '2 hours', now() - interval '1 hour', now() - interval '1 hour', 60, 0)`,
    [appointmentId, s.studioId, s.clientId, s.practitionerId, serviceId],
  );
  await adminQuery(`update public.sessions set appointment_id = $2 where id = $1`, [sessionId, appointmentId]);
  return appointmentId;
}

beforeEach(async () => {
  s = await seedStudio("chart-complete");
  ({ sessionId, blockId } = await seedSession(s));
});
afterAll(async () => {
  await closePool();
});

describe("0558: completing and reopening a chart", () => {
  it("refuses attribution to another studio even on a direct write", async () => {
    const other = await seedStudio("chart-other");
    await complete(s.userId);
    const before = await state();
    await expect(adminQuery(
      "update public.sessions set chart_completed_by = $1 where id = $2",
      [other.practitionerId, sessionId],
    )).rejects.toMatchObject({ code: "23503", constraint: "sessions_chart_completed_by_same_studio_fk" });
    expect(await state()).toEqual(before);
  });

  it("a new session starts open and tracked; completing records who and when, once", async () => {
    expect(await state()).toMatchObject({ chart_completed_at: null, chart_completed_by: null, chart_completion_tracked: true });
    await complete(s.userId);
    const after = await state();
    expect(after.chart_completed_at).not.toBeNull();
    expect(after.chart_completed_by).toBe(s.practitionerId);
    await complete(s.userId);
    expect((await state()).chart_completed_at?.getTime()).toBe(after.chart_completed_at?.getTime());
    expect(await events()).toEqual([{ kind: "completed", actor_practitioner_id: s.practitionerId, reason: null }]);
  });

  it("reverses and reapplies 0573 without losing completion history or changing access", async () => {
    await complete(s.userId);
    const original = readFileSync("supabase/migrations/0558_chart_completion_state.sql", "utf8");
    const up = readFileSync("supabase/migrations/0573_laser_chart_completion.sql", "utf8");
    const down = readFileSync("supabase/rollbacks/0573_laser_chart_completion.down.sql", "utf8");
    function body(sql: string) {
      const match = /create or replace function public\.complete_session_chart\([\s\S]*?as \$\$([\s\S]*?)\$\$;/.exec(sql);
      if (!match) throw new Error("Missing chart completion function");
      return match[1];
    }
    function insideTransaction(sql: string) {
      expect(sql.match(/^(?:begin|commit);$/gmi)).toEqual(["begin;", "commit;"]);
      return sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
    }

    const discard = new Error("discard local chart rehearsal");
    await expect(adminTx(async q => {
      const snapshot = async () => (await q(`
        select p.prosrc as body, p.prosecdef, p.proconfig, p.proowner, p.proacl::text as grants,
               has_function_privilege('authenticated', p.oid, 'execute') as member,
               has_function_privilege('anon', p.oid, 'execute') as anonymous,
               has_function_privilege('service_role', p.oid, 'execute') as service_access,
               to_jsonb(s) as chart, to_jsonb(e) as event
          from pg_proc p
          cross join public.sessions s
          join public.session_chart_events e on e.session_id = s.id
         where p.oid = 'public.complete_session_chart(uuid)'::regprocedure and s.id = $1
      `, [sessionId])).rows;
      const before = await snapshot();
      expect(before).toMatchObject([{
        body: body(up), prosecdef: true, member: true, anonymous: false, service_access: false,
        chart: { chart_completed_by: s.practitionerId },
        event: { kind: "completed", actor_practitioner_id: s.practitionerId },
      }]);
      expect(body(original)).not.toBe(body(up));
      await q(insideTransaction(down));
      expect(await snapshot()).toEqual([{ ...before[0], body: body(original) }]);
      await q(insideTransaction(up));
      expect(await snapshot()).toEqual(before);
      throw discard;
    })).rejects.toBe(discard);
  });

  it("requires a live entry on this laser session, without requiring an electrolysis block", async () => {
    const laser = randomUUID();
    await adminQuery("insert into public.sessions(id,studio_id,client_id,practitioner_id,modality) values ($1,$2,$3,$4,'laser')",
      [laser, s.studioId, s.clientId, s.practitionerId]);
    await adminQuery("insert into public.laser_entries(session_id,zone,deleted_at) values ($1,'arm',now())", [laser]);
    await expect(complete(s.userId, laser)).rejects.toMatchObject({ code: "23514" });
    expect(await events(laser)).toEqual([]);
    await adminQuery("insert into public.laser_entries(session_id,zone) values ($1,'leg')", [laser]);
    await complete(s.userId, laser);
    await complete(s.userId, laser);
    expect(await events(laser)).toEqual([{ kind: "completed", actor_practitioner_id: s.practitionerId, reason: null }]);
  });

  it("refuses to complete an empty chart and writes nothing", async () => {
    await adminQuery(`update public.session_blocks set deleted_at = now() where id = $1`, [blockId]);
    await expect(complete(s.userId)).rejects.toMatchObject({ code: "23514" });
    expect((await state()).chart_completed_at).toBeNull();
    expect(await events()).toEqual([]);
  });

  it("reopening needs a reason in words and an already complete chart", async () => {
    await expect(reopen(s.userId, "A valid reason")).rejects.toThrow(/not complete/);
    expect(await events()).toEqual([]);
    await complete(s.userId);
    await expect(reopen(s.userId, "   ")).rejects.toMatchObject({ code: "23514" });
    await expect(reopen(s.userId, null)).rejects.toMatchObject({ code: "23514" });
    await reopen(s.userId, "Forgot the second area");
    expect(await state()).toMatchObject({ chart_completed_at: null, chart_completed_by: null });
    expect((await events()).map((e) => [e.kind, e.reason])).toEqual([
      ["completed", null],
      ["reopened", "Forgot the second area"],
    ]);
  });

  it("only an active practitioner of the session's studio may complete or reopen it", async () => {
    const other = await seedStudio("chart-other");
    await expect(complete(other.userId)).rejects.toMatchObject({ code: "23514" });
    const member = await seedMember(s, "chart-member");
    await complete(member.userId);
    expect((await state()).chart_completed_by).toBe(member.practitionerId);
    await adminQuery(`update public.practitioners set active = false where id = $1`, [member.practitionerId]);
    await expect(reopen(member.userId, "Needs a correction")).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0558: appointment completion, chart completion and payment stay independent", () => {
  it("payment with the chart still open leaves it open; completing it later changes no appointment or payment row", async () => {
    const appointmentId = await completedAppointment();
    const paid = await asUser(s.userId, (q) =>
      q(`select * from public.record_appointment_settlement($1,$2,'paid_cash',5000,null,false)`, [s.studioId, appointmentId]),
    );
    expect(paid.rows[0].result).toBe("recorded");
    const settled = await adminQuery(`select count(*)::int n from public.appointment_settlements where appointment_id = $1`, [appointmentId]);
    expect(settled.rows[0].n).toBe(1);
    expect((await state()).chart_completed_at).toBeNull();
    expect(await events()).toEqual([]);
    const before = await adminQuery(
      `select (select to_jsonb(a) from public.appointments a where a.id = $1) appt,
              (select jsonb_agg(to_jsonb(x) order by x.id) from public.appointment_settlements x where x.appointment_id = $1) settlements`,
      [appointmentId],
    );
    await complete(s.userId);
    await reopen(s.userId, "Adding a photo note");
    await complete(s.userId);
    const after = await adminQuery(
      `select (select to_jsonb(a) from public.appointments a where a.id = $1) appt,
              (select jsonb_agg(to_jsonb(x) order by x.id) from public.appointment_settlements x where x.appointment_id = $1) settlements`,
      [appointmentId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it("a chart can be completed before the appointment is completed or paid", async () => {
    const appointmentId = await completedAppointment();
    await adminQuery(`update public.appointments set status = 'confirmed' where id = $1`, [appointmentId]);
    await complete(s.userId);
    const appt = await adminQuery(`select status from public.appointments where id = $1`, [appointmentId]);
    expect(appt.rows[0].status).toBe("confirmed");
    const settled = await adminQuery(`select count(*)::int n from public.appointment_settlements where appointment_id = $1`, [appointmentId]);
    expect(settled.rows[0].n).toBe(0);
  });
});

describe("0558: an edit after completion keeps the chart complete and is recorded once", () => {
  it("records one edited_after_completion event across several clinical edits", async () => {
    await complete(s.userId);
    await adminQuery(`update public.sessions set session_notes = 'Added after completion' where id = $1`, [sessionId]);
    await adminQuery(`insert into public.session_blocks (id, studio_id, session_id) values ($1,$2,$3)`, [randomUUID(), s.studioId, sessionId]);
    await adminQuery(`update public.session_blocks set deleted_at = now() where id = $1`, [blockId]);
    expect((await state()).chart_completed_at).not.toBeNull();
    expect((await events()).map((e) => e.kind)).toEqual(["completed", "edited_after_completion"]);
  });

  it("an edit while the chart is open records nothing; a reopen and new completion starts a fresh mark", async () => {
    await adminQuery(`update public.sessions set session_notes = 'open edit' where id = $1`, [sessionId]);
    expect(await events()).toEqual([]);
    await complete(s.userId);
    await adminQuery(`update public.sessions set session_notes = 'after 1' where id = $1`, [sessionId]);
    await reopen(s.userId, "Correcting the area");
    await adminQuery(`update public.sessions set session_notes = 'while reopened' where id = $1`, [sessionId]);
    await complete(s.userId);
    await adminQuery(`update public.sessions set session_notes = 'after 2' where id = $1`, [sessionId]);
    expect((await events()).map((e) => e.kind)).toEqual([
      "completed",
      "edited_after_completion",
      "reopened",
      "completed",
      "edited_after_completion",
    ]);
  });

  it("an edit whose transaction began before the completion is still marked against that completion", async () => {
    const a = new Client({ connectionString: resolveLocalDbUrl() });
    await a.connect();
    try {
      await a.query("begin");
      await a.query("select now()");
      await new Promise((r) => setTimeout(r, 50));
      await complete(s.userId);
      await a.query(`update public.sessions set session_notes = 'late edit' where id = $1`, [sessionId]);
      await a.query("commit");
    } finally {
      await a.end();
    }
    const r = await adminQuery(
      `select count(*)::int n from public.session_chart_events e join public.sessions s on s.id = e.session_id
        where e.session_id = $1 and e.kind = 'edited_after_completion'
          and e.completion_at = s.chart_completed_at and e.created_at >= s.chart_completed_at`,
      [sessionId],
    );
    expect(r.rows[0].n).toBe(1);
  });

  it("two concurrent edits of different areas of one completed chart write one mark", async () => {
    const second = randomUUID();
    await adminQuery(`insert into public.session_blocks (id, studio_id, session_id) values ($1,$2,$3)`, [second, s.studioId, sessionId]);
    await complete(s.userId);
    const a = new Client({ connectionString: resolveLocalDbUrl() });
    const b = new Client({ connectionString: resolveLocalDbUrl() });
    await a.connect();
    await b.connect();
    try {
      await a.query("begin");
      await b.query("begin");
      await a.query(`update public.session_blocks set updated_at = now() where id = $1`, [blockId]);
      const bEdit = b.query(`update public.session_blocks set updated_at = now() where id = $1`, [second]);
      await new Promise((r) => setTimeout(r, 300));
      await a.query("commit");
      await bEdit;
      await b.query("commit");
    } finally {
      await a.end();
      await b.end();
    }
    expect((await events()).map((e) => e.kind)).toEqual(["completed", "edited_after_completion"]);
  });

  it("a price or appointment link change is not a clinical edit", async () => {
    await complete(s.userId);
    await completedAppointment();
    await adminQuery(`update public.sessions set price_paid_cents = 4000 where id = $1`, [sessionId]);
    expect((await events()).map((e) => e.kind)).toEqual(["completed"]);
  });
});

describe("0558: the event history is append-only and studio-scoped", () => {
  it("refuses update and delete for every role, and shows events only to the studio's members", async () => {
    await complete(s.userId);
    await expect(adminQuery(`update public.session_chart_events set reason = 'x' where session_id = $1`, [sessionId])).rejects.toThrow();
    await expect(adminQuery(`delete from public.session_chart_events where session_id = $1`, [sessionId])).rejects.toThrow();
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      const r = await adminQuery(
        `select has_table_privilege($1, 'public.session_chart_events', 'INSERT') i,
                has_table_privilege($1, 'public.session_chart_events', 'UPDATE') u,
                has_table_privilege($1, 'public.session_chart_events', 'DELETE') d`,
        [role],
      );
      expect(r.rows[0]).toEqual({ i: false, u: false, d: false });
    }
    const mine = await asUser(s.userId, (q) => q(`select count(*)::int n from public.session_chart_events where session_id = $1`, [sessionId]));
    expect(mine.rows[0].n).toBe(1);
    const other = await seedStudio("chart-peek");
    const theirs = await asUser(other.userId, (q) => q(`select count(*)::int n from public.session_chart_events where session_id = $1`, [sessionId]));
    expect(theirs.rows[0].n).toBe(0);
  });

  it("the two commands are authenticated-only and the trigger function is callable by no one", async () => {
    const r = await adminQuery(
      `select p.oid::regprocedure::text f,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') a,
              has_function_privilege('anon', p.oid, 'EXECUTE') an,
              has_function_privilege('service_role', p.oid, 'EXECUTE') sv,
              has_function_privilege('public', p.oid, 'EXECUTE') pu
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('complete_session_chart', 'reopen_session_chart', 'note_chart_edited_after_completion', 'refuse_session_chart_event_change')
        order by 1`,
    );
    expect(r.rows).toEqual([
      { f: "complete_session_chart(uuid)", a: true, an: false, sv: false, pu: false },
      { f: "note_chart_edited_after_completion()", a: false, an: false, sv: false, pu: false },
      { f: "refuse_session_chart_event_change()", a: false, an: false, sv: false, pu: false },
      { f: "reopen_session_chart(uuid,text)", a: true, an: false, sv: false, pu: false },
    ]);
    await expect(asRole("service_role", (q) => q(`select public.complete_session_chart($1)`, [sessionId]))).rejects.toMatchObject({ code: "42501" });
  });
});
