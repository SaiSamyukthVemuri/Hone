import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { adminQuery, adminTx, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioA, type SynthStudio } from "./helpers/synth-fleet";

const TZ = "America/Toronto";
const GATE = 743743;
const CANCEL = `select public.practitioner_cancel_appointment($1,$2,$3,'test') as result`;
const MOVE = `select (public.move_or_reassign_appointment($1,$2,$3,$3,$4,$5,$6,true)).result`;
let S: SynthStudio;
let serviceId: string;
let day: string;
let ruleId: string;
let pool: Pool;

const plusDays = async (n: number) =>
  (await adminQuery(`select ((now() at time zone $1)::date + $2::int)::text d`, [TZ, n])).rows[0].d as string;
async function book(hhmm: string): Promise<string> {
  const r = await adminQuery(
    `select * from public.create_internal_appointment_v2($1,$2,$2,$3,$4,($5::date + $6::time) at time zone $7,$8,null,null,false)`,
    [S.studioId, S.practitionerId, S.clientId, serviceId, day, hhmm, TZ, (randomUUID() + randomUUID()).replace(/-/g, "")],
  );
  expect(r.rows[0].result).toBe("created");
  return r.rows[0].appointment_id as string;
}
async function breakCopies(): Promise<string[]> {
  const r = await adminQuery(
    `select to_char(r.starts_at at time zone $3,'HH24:MI') || '-' || to_char(r.ends_at at time zone $3,'HH24:MI') c
       from public.studio_calendar_reservations r
       join public.studio_recurring_break_occurrences o on o.id = r.source_id
      where o.rule_id = $1 and o.occurrence_date = $2::date`,
    [ruleId, day, TZ],
  );
  return r.rows.map((x) => x.c as string);
}
async function saveAndExtendLunch(): Promise<void> {
  ruleId = (
    await adminQuery(
      `select public.create_recurring_break_rule_and_materialize($1,'Lunch',array[1,2,3,4,5],'12:00','13:00',true,$2,$3::date,null) id`,
      [S.studioId, S.practitionerId, await plusDays(386)],
    )
  ).rows[0].id as string;
  await adminQuery(`select * from public.extend_recurring_break_rule($1,$2::date)`, [ruleId, await plusDays(400)]);
}
// Constraint: test-only pause, a session with test.gate = 'on' stops after it freed the visit's own time and before it rewrites the break.
async function pauseAfterFreeingAVisit(): Promise<void> {
  await adminQuery(`create or replace function public.zz_test_gate() returns trigger language plpgsql as $f$ begin
    if current_setting('test.gate', true) = 'on' and old.source_kind = 'appointment' then perform pg_advisory_xact_lock_shared(${GATE}); end if;
    return null; end $f$`);
  await adminQuery(`create trigger zz_test_gate_trg after delete on public.studio_calendar_reservations for each row execute function public.zz_test_gate()`);
}
const pidOf = async (c: PoolClient) => (await c.query("select pg_backend_pid() pid")).rows[0].pid as number;
const isBlocked = async (pid: number) =>
  (await adminQuery("select cardinality(pg_blocking_pids($1)) n", [pid])).rows[0].n as number;
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? "error");

beforeEach(async () => {
  S = await seedSynthStudioA();
  await adminQuery(`update public.studios set timezone = $2, buffer_minutes = 0 where id = $1`, [S.studioId, TZ]);
  await seedStudioWideOpenAllWeek(S.studioId, "09:00", "17:00");
  serviceId = (
    await adminQuery(
      `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
       values ($1,$2,'Short visit',15,0,true) returning id`,
      [randomUUID(), S.studioId],
    )
  ).rows[0].id as string;
  // Constraint: a Tuesday past the save horizon, so the visits exist before the nightly run brings the break to that day.
  day = (
    await adminQuery(`select (d + ((2 - extract(dow from d)::int + 7) % 7))::text d from (select $1::date d) x`, [await plusDays(390)])
  ).rows[0].d as string;
  pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 3 });
});
afterEach(async () => {
  await pool.end();
  await adminQuery(`drop trigger if exists zz_test_gate_trg on public.studio_calendar_reservations`);
  await adminQuery(`drop function if exists public.zz_test_gate()`);
  await dropSynthStudio(S);
});
afterAll(closePool);

describe("releasing visits inside one recurring break at the same time", () => {
  it("cancels both visits at the edges of a break and restores the whole break", async () => {
    const first = await book("12:00");
    const last = await book("12:45");
    await saveAndExtendLunch();
    expect(await breakCopies()).toEqual(["12:15-12:45"]);
    const a = await pool.connect();
    const b = await pool.connect();
    let second: string;
    try {
      await a.query("begin");
      await a.query(CANCEL, [first, S.studioId, S.practitionerId]);
      const pid = await pidOf(b);
      const pending = outcome(b.query(CANCEL, [last, S.studioId, S.practitionerId]));
      await expect.poll(() => isBlocked(pid), { timeout: 10_000 }).toBeGreaterThan(0);
      await a.query("commit");
      second = await pending;
    } finally {
      await a.query("rollback").catch(() => undefined);
      a.release();
      b.release();
    }
    expect({ second, copies: await breakCopies() }).toEqual({ second: "ok", copies: ["12:00-13:00"] });
  });

  it("saves a closure while a visit in that day's break is being cancelled", async () => {
    const visit = await book("12:00");
    await saveAndExtendLunch();
    await pauseAfterFreeingAVisit();
    const gate = await pool.connect();
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await gate.query(`select pg_advisory_lock(${GATE})`);
      await a.query("set test.gate = 'on'");
      const pidA = await pidOf(a);
      const pidB = await pidOf(b);
      const cancel = outcome(a.query(CANCEL, [visit, S.studioId, S.practitionerId]));
      await expect.poll(() => isBlocked(pidA), { timeout: 10_000 }).toBeGreaterThan(0);
      const closure = outcome(
        b.query(`insert into public.studio_blockouts (id, studio_id, starts_on, ends_on, reason) values ($1,$2,$3,$3,'Closed')`, [randomUUID(), S.studioId, day]),
      );
      await expect.poll(() => isBlocked(pidB), { timeout: 10_000 }).toBeGreaterThan(0);
      await gate.query(`select pg_advisory_unlock(${GATE})`);
      expect({ cancel: await cancel, closure: await closure }).toEqual({ cancel: "ok", closure: "ok" });
    } finally {
      await gate.query("select pg_advisory_unlock_all()");
      gate.release();
      a.release();
      b.release();
    }
    expect(await breakCopies()).toEqual([]);
  });
});

describe("a no-show marked inside a break that is still going on", () => {
  for (const command of ["cancel", "move"] as const) it(`keeps both results when the no-show races a ${command} of a later visit in the same break`, async () => {
    const at = (await adminQuery(`select date_trunc('minute', now()) t`)).rows[0].t as Date;
    const t = (min: number) => new Date(at.getTime() + min * 60_000).toISOString();
    const visit = async (from: number, to: number) =>
      (
        await adminQuery(
          `insert into public.appointments (studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status, booked_outside_availability)
           values ($1,$2,$3,$4,$5,$6,'confirmed',true) returning id`,
          [S.studioId, S.clientId, S.practitionerId, t(from), t(to), to - from],
        )
      ).rows[0].id as string;
    const missed = await visit(-30, -10);
    await visit(-10, 20);
    const later = await visit(20, 30);
    const occurrence = (
      await adminQuery(
        `insert into public.studio_recurring_break_occurrences (studio_id, occurrence_date, starts_at, ends_at)
         values ($1, current_date, $2, $3) returning id`,
        [S.studioId, t(-30), t(30)],
      )
    ).rows[0].id as string;
    const copies = async () =>
      (
        await adminQuery(
          `select starts_at, ends_at from public.studio_calendar_reservations where source_kind='recurring_break_occurrence' and source_id=$1`,
          [occurrence],
        )
      ).rows.map((r) => [(r.starts_at as Date).toISOString(), (r.ends_at as Date).toISOString()]);
    expect(await copies()).toEqual([]);

    await pauseAfterFreeingAVisit();
    const gate = await pool.connect();
    const a = await pool.connect();
    const b = await pool.connect();
    let marked: unknown;
    let released: unknown;
    try {
      await gate.query(`select pg_advisory_lock(${GATE})`);
      await a.query("set test.gate = 'on'");
      const pidA = await pidOf(a);
      const pidB = await pidOf(b);
      const marking = a
        .query(`select public.mark_appointment_no_show($1,$2,$3) r`, [missed, S.studioId, S.practitionerId])
        .then((r) => r.rows[0].r, (e: { code?: string }) => e.code);
      await expect.poll(() => isBlocked(pidA), { timeout: 10_000 }).toBeGreaterThan(0);
      const pending = (
        command === "cancel"
          ? b.query(CANCEL, [later, S.studioId, S.practitionerId])
          : b.query(MOVE, [later, S.studioId, S.practitionerId, t(20), t(30), t(24 * 60)])
      ).then((r) => r.rows[0].result, (e: { code?: string }) => e.code);
      await expect.poll(() => isBlocked(pidB), { timeout: 10_000 }).toBeGreaterThan(0);
      await gate.query(`select pg_advisory_unlock(${GATE})`);
      marked = await marking;
      released = await pending;
    } finally {
      await gate.query("select pg_advisory_unlock_all()");
      gate.release();
      a.release();
      b.release();
    }
    const statuses = (await adminQuery(`select status from public.appointments where id = any($1) order by starts_at`, [[missed, later]])).rows;
    expect({ marked, released, statuses, copies: await copies() }).toEqual({
      marked: "marked",
      released: command === "cancel" ? "cancelled" : "moved",
      statuses: [{ status: "no_show" }, { status: command === "cancel" ? "cancelled" : "confirmed" }],
      copies: [[t(-30), t(-10)]],
    });
  });
});

describe("staff cancel against another command on the same visit", () => {
  it("finishes both when the same visit is being moved", async () => {
    const visit = await book("12:00");
    const at = (await adminQuery(`select starts_at s, ends_at e, starts_at + interval '2 hours' n from public.appointments where id=$1`, [visit])).rows[0];
    // Constraint: test-only pause, hold the cancel after it took the visit row and before it changes the visit.
    await adminQuery(`create or replace function public.zz_test_gate() returns trigger language plpgsql as $f$ begin
      if current_setting('test.gate', true) = 'on' then perform pg_advisory_xact_lock_shared(${GATE}); end if; return new; end $f$`);
    await adminQuery(`create trigger zz_test_gate_trg before update on public.appointments for each row execute function public.zz_test_gate()`);
    const gate = await pool.connect();
    const a = await pool.connect();
    const b = await pool.connect();
    const answer = (p: Promise<{ rows: Array<{ result: string }> }>) => p.then((r) => r.rows[0].result, (e: { code?: string }) => e.code);
    try {
      await gate.query(`select pg_advisory_lock(${GATE})`);
      await a.query("set test.gate = 'on'");
      const pidA = await pidOf(a);
      const pidB = await pidOf(b);
      const cancelling = answer(a.query(CANCEL, [visit, S.studioId, S.practitionerId]));
      await expect.poll(() => isBlocked(pidA), { timeout: 10_000 }).toBeGreaterThan(0);
      const moving = answer(b.query(MOVE, [visit, S.studioId, S.practitionerId, at.s, at.e, at.n]));
      await expect.poll(() => isBlocked(pidB), { timeout: 10_000 }).toBeGreaterThan(0);
      await gate.query(`select pg_advisory_unlock(${GATE})`);
      expect({ cancelling: await cancelling, moving: await moving }).toEqual({ cancelling: "cancelled", moving: "appointment_not_movable" });
    } finally {
      await gate.query("select pg_advisory_unlock_all()");
      gate.release();
      a.release();
      b.release();
      await adminQuery(`drop trigger if exists zz_test_gate_trg on public.appointments`);
    }
  });

  for (const [command, expected] of [["mark_appointment_no_show", "no_show"], ["mark_appointment_complete", "completed"]] as const)
    it(`answers not_cancelable while ${command} is running, and both commands finish`, async () => {
      const visit = (
        await adminQuery(
          `insert into public.appointments (studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status, booked_outside_availability)
           values ($1,$2,$3,now() - interval '40 minutes',now() - interval '10 minutes',30,'confirmed',true) returning id`,
          [S.studioId, S.clientId, S.practitionerId],
        )
      ).rows[0].id as string;
      // Constraint: test-only pause, hold the marking command after it took the visit row and before its audit row needs the studio.
      await adminQuery(`create or replace function public.zz_test_gate() returns trigger language plpgsql as $f$ begin
        if current_setting('test.gate', true) = 'on' then perform pg_advisory_xact_lock_shared(${GATE}); end if; return new; end $f$`);
      await adminQuery(`create trigger zz_test_gate_trg before insert on public.appointment_audit for each row execute function public.zz_test_gate()`);
      const gate = await pool.connect();
      const a = await pool.connect();
      const b = await pool.connect();
      try {
        await gate.query(`select pg_advisory_lock(${GATE})`);
        await a.query("set test.gate = 'on'");
        const pidA = await pidOf(a);
        const marking = outcome(a.query(`select public.${command}($1,$2,$3)`, [visit, S.studioId, S.practitionerId]));
        await expect.poll(() => isBlocked(pidA), { timeout: 10_000 }).toBeGreaterThan(0);
        const cancelling = b.query(CANCEL, [visit, S.studioId, S.practitionerId]).then((r) => r.rows[0].result, (e: { code?: string }) => e.code);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await gate.query(`select pg_advisory_unlock(${GATE})`);
        expect({ marking: await marking, cancelling: await cancelling }).toEqual({ marking: "ok", cancelling: "not_cancelable" });
      } finally {
        await gate.query("select pg_advisory_unlock_all()");
        gate.release();
        a.release();
        b.release();
        await adminQuery(`drop trigger if exists zz_test_gate_trg on public.appointment_audit`);
      }
      expect((await adminQuery(`select status from public.appointments where id=$1`, [visit])).rows).toEqual([{ status: expected }]);
    });
});

describe("the nightly run rewriting a break while a visit in it is released", () => {
  it("leaves the whole break, and neither command fails", async () => {
    const first = await book("12:00");
    const last = await book("12:45");
    await saveAndExtendLunch();
    // Constraint: the first visit is gone but its break copy is stale, so the nightly run has something to rewrite.
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(`update public.appointments set status = 'cancelled' where id = $1`, [first]);
      await q(`delete from public.studio_calendar_reservations where source_kind='appointment' and source_id=$1`, [first]);
    });
    const holder = await pool.connect();
    const nightly = await pool.connect();
    const release = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query(
        `select 1 from public.studio_calendar_reservations r join public.studio_recurring_break_occurrences o on o.id = r.source_id
          where o.rule_id = $1 and o.occurrence_date = $2::date for update of r`,
        [ruleId, day],
      );
      const pidN = await pidOf(nightly);
      const pidR = await pidOf(release);
      const extended = outcome(nightly.query(`select * from public.extend_recurring_break_rule($1,$2::date)`, [ruleId, await plusDays(400)]));
      await expect.poll(() => isBlocked(pidN), { timeout: 10_000 }).toBeGreaterThan(0);
      const released = outcome(release.query(`update public.appointments set status = 'cancelled' where id = $1`, [last]));
      await expect.poll(() => isBlocked(pidR), { timeout: 10_000 }).toBeGreaterThan(0);
      await holder.query("commit");
      expect({ extended: await extended, released: await released }).toEqual({ extended: "ok", released: "ok" });
    } finally {
      await holder.query("rollback").catch(() => undefined);
      holder.release();
      nightly.release();
      release.release();
    }
    expect(await breakCopies()).toEqual(["12:00-13:00"]);
  });
});

describe("undoing a mistaken cancel inside a break", () => {
  const undo = async (id: string) =>
    (
      await adminQuery(`select public.revert_appointment_outcome($1,$2,$3,'cancelled','cancelled by mistake') r`, [id, S.studioId, S.userId])
    ).rows[0].r as string;
  const cancel = async (id: string) =>
    (await adminQuery(CANCEL, [id, S.studioId, S.practitionerId])).rows[0].result as string;

  it("gives the visit its place back and trims the break again, while a new booking there is still refused", async () => {
    const visit = await book("12:00");
    await saveAndExtendLunch();
    expect(await cancel(visit)).toBe("cancelled");
    expect(await breakCopies()).toEqual(["12:00-13:00"]);
    await expect(
      adminQuery(
        `insert into public.appointments (studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status, booked_outside_availability)
         values ($1,$2,$3,($4::date + time '12:00') at time zone $5,($4::date + time '12:15') at time zone $5,15,'confirmed',true)`,
        [S.studioId, S.clientId, S.practitionerId, day, TZ],
      ),
    ).rejects.toMatchObject({ code: "23P01" });
    expect(await undo(visit)).toBe("ok");
    expect(await breakCopies()).toEqual(["12:15-13:00"]);
  });

  it("refuses the undo, and keeps the break whole, when the break was saved after the cancel", async () => {
    const visit = await book("12:00");
    expect(await cancel(visit)).toBe("cancelled");
    await saveAndExtendLunch();
    expect(await undo(visit)).toBe("slot_conflict");
    expect(await breakCopies()).toEqual(["12:00-13:00"]);
  });
});
