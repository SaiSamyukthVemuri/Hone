// Reproduction for PR #2788 (0743). Copy to tests/db/. Both tests fail at 614a7d21c6.
// 1: two visits at opposite edges of one break, cancelled together: the second cancel is rolled back with 23505.
// 2: a closure saved while a visit in that day's break is being cancelled: deadlock 40P01.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioA, type SynthStudio } from "./helpers/synth-fleet";

const TZ = "America/Toronto";
const GATE = 743743;
const CANCEL = `select public.practitioner_cancel_appointment($1,$2,$3,'test') as result`;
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
  // A Tuesday past the save horizon, so the visits exist before the nightly run brings the break to that day.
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
    // Test-only pause: hold the cancel after it frees the visit's reservation and before it rewrites the break copy.
    await adminQuery(`create or replace function public.zz_test_gate() returns trigger language plpgsql as $f$ begin
      if current_setting('test.gate', true) = 'on' and old.source_kind = 'appointment' then perform pg_advisory_xact_lock_shared(${GATE}); end if;
      return null; end $f$`);
    await adminQuery(`create trigger zz_test_gate_trg after delete on public.studio_calendar_reservations for each row execute function public.zz_test_gate()`);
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
