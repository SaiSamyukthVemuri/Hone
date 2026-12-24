import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, resolveLocalDbUrl, seedMember, seedStudio } from "./helpers/harness";

const casSql = "select public.set_appointment_notes_if_current($1,$2,$3,$4,$5) as result";

async function fixture(notes: string | null) {
  const studio = await seedStudio("notes-cas");
  const { rows } = await adminQuery(
    `insert into public.appointments
       (studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status,
        cancellation_token_hash, buffer_minutes_snapshot, blocked_ends_at, notes)
     values ($1,$2,$3,now()+interval '1 day',now()+interval '1 day 30 minutes',30,'confirmed',
             $4,0,now()+interval '1 day 30 minutes',$5)
     returning id`,
    [studio.studioId, studio.practitionerId, studio.clientId, createHash("sha256").update(randomUUID()).digest("hex"), notes],
  );
  return { studio, appointmentId: rows[0].id as string };
}

const saved = async (id: string) =>
  (await adminQuery("select notes, updated_at from public.appointments where id=$1", [id])).rows[0];
const audit = async (id: string) =>
  (await adminQuery("select actor_id, details from public.appointment_audit where appointment_id=$1 and action='notes_corrected'", [id])).rows;

afterAll(closePool);

describe("appointment notes compare and set", () => {
  it("serializes two active editors and refuses the stale write without changing timestamps or audit", async () => {
    const { studio, appointmentId } = await fixture("Opening notes");
    const otherEditor = await seedMember(studio, "notes-cas-editor");
    const pool = new pg.Pool({ connectionString: resolveLocalDbUrl(), max: 2 });
    const first = await pool.connect();
    const second = await pool.connect();
    let candidate: Promise<pg.QueryResult<{ result: string }>> | undefined;
    try {
      await first.query("begin");
      await second.query("set statement_timeout = '10s'");
      const pid = (await second.query("select pg_backend_pid() as pid")).rows[0].pid;
      expect((await first.query(casSql, [appointmentId, studio.studioId, studio.userId, "First edit", "Opening notes"])).rows[0].result).toBe("ok");
      const firstSaved = (await first.query("select notes, updated_at from public.appointments where id=$1", [appointmentId])).rows[0];
      candidate = second.query<{ result: string }>(casSql, [appointmentId, studio.studioId, otherEditor.userId, "Stale edit", "Opening notes"]);
      void candidate.catch(() => undefined);
      await expect.poll(async () =>
        (await adminQuery("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type,
      { timeout: 5000 }).toBe("Lock");
      await first.query("commit");
      expect((await candidate).rows[0].result).toBe("notes_changed");
      expect(await saved(appointmentId)).toEqual(firstSaved);
      expect(firstSaved.notes).toBe("First edit");
      expect(await audit(appointmentId)).toEqual([{
        actor_id: studio.practitionerId,
        details: { source: "appointment_repair_command", previous_length: 13, new_length: 10, cleared: false },
      }]);
      expect((await adminQuery(casSql, [appointmentId, studio.studioId, otherEditor.userId, "Reviewed edit", "First edit"])).rows[0].result).toBe("ok");
      expect((await saved(appointmentId)).notes).toBe("Reviewed edit");
    } finally {
      await first.query("rollback");
      if (candidate) await candidate.catch(() => undefined);
      first.release();
      second.release();
      await pool.end();
    }
  });

  it("keeps exact nullable expectations and preserves scope and API grants", async () => {
    const { studio, appointmentId } = await fixture(null);
    const outside = await seedStudio("notes-cas-other");
    const call = async (studioId: string, userId: string, expected: string | null) =>
      (await adminQuery(casSql, [appointmentId, studioId, userId, "Saved note", expected])).rows[0].result;
    const initial = await saved(appointmentId);
    expect(await call(studio.studioId, outside.userId, null)).toBe("not_a_member");
    expect(await call(outside.studioId, outside.userId, null)).toBe("appointment_not_found");
    expect(await call(studio.studioId, studio.userId, "")).toBe("notes_changed");
    expect(await saved(appointmentId)).toEqual(initial);
    expect(await audit(appointmentId)).toEqual([]);
    expect(await call(studio.studioId, studio.userId, null)).toBe("ok");
    expect(await call(studio.studioId, studio.userId, "Saved note ")).toBe("notes_changed");
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(casSql, [appointmentId, studio.studioId, studio.userId, "Refused", "Saved note"])))
        .rejects.toMatchObject({ code: "42501" });
    }
    const selectNotes = "select notes from public.appointments where id=$1 and studio_id=$2";
    const scope = [appointmentId, studio.studioId];
    expect((await asUser(studio.userId, (q) => q(selectNotes, scope))).rows).toEqual([{ notes: "Saved note" }]);
    expect((await asUser(outside.userId, (q) => q(selectNotes, scope))).rows).toEqual([]);
    expect((await saved(appointmentId)).notes).toBe("Saved note");
    expect(await audit(appointmentId)).toHaveLength(1);
  });
});
