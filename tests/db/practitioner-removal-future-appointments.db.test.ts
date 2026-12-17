// PD-P22-01 (0527): removing a practitioner while they still have future
// confirmed appointments is refused inside set_practitioner_active_locked,
// under the same studio row lock the booking commands take. History is never
// touched: past, completed and cancelled appointments keep their practitioner.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
import { isRepoMax } from "../migrations/helpers/migration-state";

let B: SynthStudio;
let serviceId: string;
const owner = () => B.practitioners[0].practitionerId;
const P = (i: number) => B.practitioners[i].practitionerId;
const DATE = "2031-09-15";
const T = (hhmm: string) => `${DATE}T${hhmm}:00.000Z`;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = true,
       practitioner_capacity_booking_enabled = true, timezone = 'UTC', buffer_minutes = 0 where id = $1`,
    [B.studioId],
  );
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Consult',30,0,true) returning id`,
    [randomUUID(), B.studioId],
  );
  serviceId = svc.rows[0].id as string;
  await seedStudioWideOpenAllWeek(B.studioId, "09:00", "17:00");
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
});
afterAll(async () => {
  await closePool();
});

const remove = (target: string) =>
  adminQuery(`select public.set_practitioner_active_locked($1,$2,$3,false) r`, [B.studioId, owner(), target]).then(
    (r) => r.rows[0].r as string,
  );
const restore = (target: string) =>
  adminQuery(`select public.set_practitioner_active_locked($1,$2,$3,true) r`, [B.studioId, owner(), target]).then(
    (r) => r.rows[0].r as string,
  );
const isActive = (id: string) =>
  adminQuery(`select active from public.practitioners where id = $1`, [id]).then((r) => r.rows[0].active as boolean);
const bookSql = `select result, appointment_id from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`;
const book = async (target: string, start: string) => {
  const r = await adminQuery(bookSql, [B.studioId, owner(), target, B.clientId, serviceId, start, hash64()]);
  expect(r.rows[0].result).toBe("created");
  return r.rows[0].appointment_id as string;
};
const insertRaw = async (target: string, startsSql: string, status: string) => {
  const id = randomUUID();
  await adminQuery(
    `insert into public.appointments(id,studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,buffer_minutes_snapshot,blocked_ends_at,status${status === "cancelled" ? ",cancelled_at" : ""})
     values ($1,$2,$3,$4,${startsSql},${startsSql} + interval '1 hour',60,0,${startsSql} + interval '1 hour',$5${status === "cancelled" ? ",now()" : ""})`,
    [id, B.studioId, B.clientId, target, status],
  );
  return id;
};
const apptRow = (id: string) =>
  adminQuery(`select practitioner_id, status, starts_at from public.appointments where id = $1`, [id]).then((r) => r.rows[0]);

describe("0527 set_practitioner_active_locked: never silently orphan future appointments", () => {
  it("is the repository maximum migration", () => {
    expect(isRepoMax("0527")).toBe(true);
  });

  it("a future confirmed appointment refuses removal; the practitioner stays active and the appointment is unchanged", async () => {
    const appt = await book(P(1), T("10:00"));
    const before = await apptRow(appt);
    expect(await remove(P(1))).toBe("has_future_appointments");
    expect(await isActive(P(1))).toBe(true);
    expect(await apptRow(appt)).toEqual(before);
  });

  it("once the appointment is reassigned through the existing command, removal goes through", async () => {
    const appt = await book(P(1), T("10:00"));
    const row = await adminQuery(`select starts_at, ends_at from public.appointments where id = $1`, [appt]);
    const moved = await adminQuery(
      `select result from public.move_or_reassign_appointment($1,$2,$3,$4,$5,$6,$5,false)`,
      [appt, B.studioId, owner(), P(2), row.rows[0].starts_at, row.rows[0].ends_at],
    );
    expect(moved.rows[0].result).toBe("reassigned");
    expect(await remove(P(1))).toBe("ok");
    expect(await isActive(P(1))).toBe(false);
    expect((await apptRow(appt)).practitioner_id).toBe(P(2));
  });

  it("history does not block and is untouched: past confirmed, completed and cancelled appointments keep their practitioner", async () => {
    const pastOpen = await insertRaw(P(1), "now() - interval '3 days'", "confirmed");
    const pastDone = await insertRaw(P(1), "now() - interval '10 days'", "completed");
    const futureCancelled = await insertRaw(P(1), "now() + interval '10 days'", "cancelled");
    const before = await Promise.all([pastOpen, pastDone, futureCancelled].map(apptRow));
    expect(await remove(P(1))).toBe("ok");
    const after = await Promise.all([pastOpen, pastDone, futureCancelled].map(apptRow));
    expect(after).toEqual(before);
    for (const r of after) expect(r.practitioner_id).toBe(P(1));
  });

  it("only the target's own appointments count", async () => {
    await book(P(2), T("10:00"));
    expect(await remove(P(1))).toBe("ok");
  });

  it("reactivation is never refused by the check", async () => {
    expect(await remove(P(1))).toBe("ok");
    await insertRaw(P(1), "now() + interval '5 days'", "confirmed");
    expect(await restore(P(1))).toBe("ok");
    expect(await isActive(P(1))).toBe(true);
  });

  it("the owner and studio gates still answer first", async () => {
    await book(P(1), T("10:00"));
    const r = await adminQuery(`select public.set_practitioner_active_locked($1,$2,$3,false) r`, [B.studioId, P(2), P(1)]);
    expect(r.rows[0].r).toBe("not_authorized");
    expect(await remove(owner())).toBe("cannot_modify_owner");
  });

  it("a booking committed while removal waits on the studio lock is seen: removal is refused, never orphaned", async () => {
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    try {
      await c1.query("set statement_timeout = '15s'");
      await c1.query("begin");
      const booked = await c1.query(bookSql, [B.studioId, owner(), P(1), B.clientId, serviceId, T("11:00"), hash64()]);
      expect(booked.rows[0].result).toBe("created");
      let done = false;
      const pending = remove(P(1)).then((r) => {
        done = true;
        return r;
      });
      await sleep(200);
      expect(done).toBe(false);
      await c1.query("commit");
      expect(await pending).toBe("has_future_appointments");
      expect(await isActive(P(1))).toBe(true);
    } finally {
      await c1.end();
    }
  });

  it("a removal committed first makes the waiting booking refuse the inactive practitioner", async () => {
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    try {
      await c1.query("set statement_timeout = '15s'");
      await c1.query("begin");
      const r = await c1.query(`select public.set_practitioner_active_locked($1,$2,$3,false) r`, [B.studioId, owner(), P(1)]);
      expect(r.rows[0].r).toBe("ok");
      let done = false;
      const pending = adminQuery(bookSql, [B.studioId, owner(), P(1), B.clientId, serviceId, T("11:00"), hash64()]).then((x) => {
        done = true;
        return x.rows[0].result as string;
      });
      await sleep(200);
      expect(done).toBe(false);
      await c1.query("commit");
      expect(await pending).toBe("invalid_practitioner");
      const n = await adminQuery(`select count(*)::int n from public.appointments where practitioner_id = $1`, [P(1)]);
      expect(n.rows[0].n).toBe(0);
    } finally {
      await c1.end();
    }
  });

  it("grants are unchanged from 0150: service_role only", async () => {
    const sig = "public.set_practitioner_active_locked(uuid, uuid, uuid, boolean)";
    const r = await adminQuery(
      `select has_function_privilege('anon', $1, 'execute') a,
              has_function_privilege('authenticated', $1, 'execute') u,
              has_function_privilege('service_role', $1, 'execute') s,
              exists (select 1 from information_schema.routine_privileges p
                       where p.routine_schema = 'public' and p.routine_name = 'set_practitioner_active_locked'
                         and p.grantee = 'PUBLIC') pub`,
      [sig],
    );
    expect(r.rows[0]).toEqual({ a: false, u: false, s: true, pub: false });
  });
});
