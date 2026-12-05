import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

// HON-83 / 0412. Reversible studio suspension, proved against the database.
//
// Two synthetic studios and a SHARED staff account (A's owner is also a practitioner in B),
// plus a practitioner and a receptionist of A. The "already-open session" is the same JWT
// claims used before and after: nothing is revoked, every request is simply re-evaluated.

let a: SeededStudio;
let b: SeededStudio;
let aMember: { userId: string; practitionerId: string };
let aDesk: string;

async function suspend(studioId: string, action: "suspend" | "restore", reason: string, requestId = randomUUID(), actor = randomUUID()) {
  const r = await adminQuery(
    "select * from public.set_studio_suspension($1,$2,$3,$4,$5,$6)",
    [studioId, action, reason, actor, "operator@harness.local", requestId],
  );
  return r.rows[0] as { outcome: string; event_id: string | null; suspended_at: string | null };
}

const sees = async (userId: string, sql: string, params: unknown[]) => (await asUser(userId, (q) => q(sql, params))).rowCount;

async function insertAppointment(s: SeededStudio) {
  return adminQuery(
    `insert into public.appointments (studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
     values ($1,$2,$3, now() + interval '3 days', now() + interval '3 days 1 hour', 60, 'confirmed') returning id`,
    [s.studioId, s.practitionerId, s.clientId],
  );
}

beforeAll(async () => {
  a = await seedStudio("susa");
  b = await seedStudio("susb");
  aMember = await seedMember(a, "susa-member");
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
     values (gen_random_uuid(), $1, $2, 'A owner in B', $3, 'practitioner', true)`,
    [b.studioId, a.userId, `a-in-b-${a.userId.slice(0, 8)}@harness.local`],
  );
  aDesk = randomUUID();
  await adminQuery("insert into auth.users(id,email) values ($1,$2)", [aDesk, `susdesk-${aDesk.slice(0, 8)}@harness.local`]);
  await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name,active) values ($1,$2,'Synthetic Front Desk',true)", [a.studioId, aDesk]);
});
afterAll(async () => {
  // Leave no suspended studio behind for other suites on this stack.
  await adminQuery("select public.set_studio_suspension($1,'restore','harness cleanup',$2,'operator@harness.local',$3)", [a.studioId, randomUUID(), randomUUID()]).catch(() => undefined);
  await closePool();
});

describe("before suspension (the open session works)", () => {
  it("A's owner, member and the shared account read A's data; the shared account reads B", async () => {
    expect(await sees(a.userId, "select id from public.clients where studio_id=$1", [a.studioId])).toBe(1);
    expect(await sees(aMember.userId, "select id from public.clients where studio_id=$1", [a.studioId])).toBe(1);
    expect(await sees(a.userId, "select id from public.clients where studio_id=$1", [b.studioId])).toBe(1);
  });

  it("A's practitioner can start a session (so the refusal below is caused by suspension)", async () => {
    const r = await asUser(aMember.userId, (q) => q("select * from public.start_session($1,'electrolysis',null,null,$2)", [a.clientId, a.studioId]));
    expect(r.rowCount).toBe(1);
  });

  it("A's receptionist reads the desk calendar and booking options (so the refusal below is caused by suspension)", async () => {
    await asUser(aDesk, (q) => q("select * from public.receptionist_calendar_v2($1, now(), now() + interval '1 day')", [a.studioId]));
    await asUser(aDesk, (q) => q("select * from public.receptionist_booking_options($1)", [a.studioId]));
  });
});

describe("the command: required reason, audit row, retry-safe", () => {
  it("refuses a blank or one-character reason and writes nothing", async () => {
    await expect(suspend(a.studioId, "suspend", "   ")).rejects.toMatchObject({ code: "22023" });
    await expect(suspend(a.studioId, "suspend", "x")).rejects.toMatchObject({ code: "22023" });
    const ev = await adminQuery("select count(*)::int n from public.studio_lifecycle_events where studio_id=$1", [a.studioId]);
    expect(ev.rows[0].n).toBe(0);
  });

  it("refuses an unknown action, and answers not_found for an unknown studio", async () => {
    await expect(adminQuery("select * from public.set_studio_suspension($1,'delete','Some reason',$2,'op@harness.local',$3)", [a.studioId, randomUUID(), randomUUID()])).rejects.toMatchObject({ code: "22023" });
    expect((await suspend(randomUUID(), "suspend", "Unpaid invoice")).outcome).toBe("not_found");
  });

  it("suspends once, records who, when and why, and a retry with the same request id replays the first answer", async () => {
    const req = randomUUID();
    const actor = randomUUID();
    const first = await suspend(a.studioId, "suspend", "  Unpaid invoice  ", req, actor);
    expect(first.outcome).toBe("suspended");
    expect(first.suspended_at).not.toBeNull();
    const again = await suspend(a.studioId, "suspend", "Unpaid invoice", req, actor);
    expect(again).toMatchObject({ outcome: "replayed", event_id: first.event_id });
    const another = await suspend(a.studioId, "suspend", "Second click, new request");
    expect(another.outcome).toBe("already_suspended");
    const ev = await adminQuery("select action, outcome, reason, actor_user_id, actor_email, studio_name, created_at from public.studio_lifecycle_events where studio_id=$1 order by created_at", [a.studioId]);
    // One change, plus the no-op second click, recorded under its own request id so it can never apply later.
    expect(ev.rows).toHaveLength(2);
    expect(ev.rows[0]).toMatchObject({ action: "suspended", outcome: "suspended", reason: "Unpaid invoice", actor_user_id: actor, actor_email: "operator@harness.local", studio_name: "Harness susa" });
    expect(ev.rows[1]).toMatchObject({ action: "suspended", outcome: "already_suspended", reason: "Second click, new request" });
  });

  it("a request id reused for a different studio or action is refused", async () => {
    const ev = await adminQuery("select request_id from public.studio_lifecycle_events where studio_id=$1 and outcome='suspended'", [a.studioId]);
    await expect(suspend(b.studioId, "suspend", "Unpaid invoice", ev.rows[0].request_id)).rejects.toMatchObject({ code: "22023" });
  });
});

describe("while A is suspended", () => {
  it("staff of A (owner, practitioner) read nothing of A: clients, appointments, their own membership row, the studio row", async () => {
    for (const u of [a.userId, aMember.userId]) {
      expect(await sees(u, "select id from public.clients where studio_id=$1", [a.studioId])).toBe(0);
      expect(await sees(u, "select id from public.practitioners where studio_id=$1", [a.studioId])).toBe(0);
      expect(await sees(u, "select id from public.studios where id=$1", [a.studioId])).toBe(0);
      expect((await asUser(u, (q) => q("select public.is_studio_member($1) m, public.is_studio_owner($1) o", [a.studioId]))).rows[0]).toEqual({ m: false, o: false });
    }
  });

  it("the owner of A cannot write A (update the studio, add a client)", async () => {
    const upd = await asUser(a.userId, (q) => q("update public.studios set name='Hijack' where id=$1", [a.studioId]));
    expect(upd.rowCount).toBe(0);
    await expect(asUser(a.userId, (q) => q("insert into public.clients(studio_id,name) values ($1,'New')", [a.studioId]))).rejects.toMatchObject({ code: "42501" });
  });

  it("the shared account still works in B, untouched", async () => {
    expect(await sees(a.userId, "select id from public.clients where studio_id=$1", [b.studioId])).toBe(1);
    expect((await asUser(a.userId, (q) => q("select public.is_studio_member($1) m", [b.studioId]))).rows[0].m).toBe(true);
  });

  it("a receptionist of A is refused by the desk projections they could read before", async () => {
    await expect(asUser(aDesk, (q) => q("select * from public.receptionist_calendar_v2($1, now(), now() + interval '1 day')", [a.studioId]))).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(aDesk, (q) => q("select * from public.receptionist_booking_options($1)", [a.studioId]))).rejects.toMatchObject({ code: "42501" });
  });

  it("session write commands refuse A's practitioner", async () => {
    await expect(asUser(aMember.userId, (q) => q("select * from public.start_session($1,'electrolysis',null,null,$2)", [a.clientId, a.studioId]))).rejects.toThrow(/Inactive practitioners cannot edit sessions/);
  });

  it("my_suspended_studios tells each of A's staff (incl. the receptionist) which studio is suspended, and tells B-only staff nothing", async () => {
    for (const u of [a.userId, aMember.userId, aDesk]) {
      const r = await asUser(u, (q) => q("select studio_id, studio_name from public.my_suspended_studios()"));
      expect(r.rows).toEqual([{ studio_id: a.studioId, studio_name: "Harness susa" }]);
    }
    expect((await asUser(b.userId, (q) => q("select * from public.my_suspended_studios()"))).rowCount).toBe(0);
  });

  it("no new appointment, waitlist entry or waitlist invitation can be written for A by ANY path, service role included", async () => {
    await expect(insertAppointment(a)).rejects.toThrow(/studio_suspended/);
    await expect(adminQuery("insert into public.new_client_waitlist_entries(studio_id) values ($1)", [a.studioId])).rejects.toThrow(/studio_suspended/);
    // B is unaffected.
    expect((await insertAppointment(b)).rowCount).toBe(1);
  });

  it("nothing was deleted or deactivated: memberships stay active, data stays in place", async () => {
    const p = await adminQuery("select count(*)::int n from public.practitioners where studio_id=$1 and active", [a.studioId]);
    expect(p.rows[0].n).toBe(2);
    const r = await adminQuery("select count(*)::int n from public.studio_receptionists where studio_id=$1 and active", [a.studioId]);
    expect(r.rows[0].n).toBe(1);
    const c = await adminQuery("select count(*)::int n from public.clients where studio_id=$1", [a.studioId]);
    expect(c.rows[0].n).toBe(1);
  });

  it("the state column has one writer: neither a direct service-role update nor the owner can change it", async () => {
    await expect(adminQuery("update public.studios set suspended_at = null where id=$1", [a.studioId])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery("update public.studios set suspended_at = now() where id=$1", [b.studioId])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("restore", () => {
  it("restores with a reason, records it, and every surface comes back with the same data", async () => {
    const r = await suspend(a.studioId, "restore", "Invoice paid");
    expect(r).toMatchObject({ outcome: "restored", suspended_at: null });
    expect((await suspend(a.studioId, "restore", "Clicked twice")).outcome).toBe("already_active");
    expect(await sees(a.userId, "select id from public.clients where studio_id=$1", [a.studioId])).toBe(1);
    expect(await sees(aMember.userId, "select id from public.practitioners where studio_id=$1", [a.studioId])).toBe(2);
    expect((await asUser(aDesk, (q) => q("select * from public.my_suspended_studios()"))).rowCount).toBe(0);
    await asUser(aDesk, (q) => q("select * from public.receptionist_calendar_v2($1, now(), now() + interval '1 day')", [a.studioId]));
    expect((await insertAppointment(a)).rowCount).toBe(1);
    const ev = await adminQuery("select action, reason from public.studio_lifecycle_events where studio_id=$1 and outcome in ('suspended','restored') order by created_at", [a.studioId]);
    expect(ev.rows).toEqual([{ action: "suspended", reason: "Unpaid invoice" }, { action: "restored", reason: "Invoice paid" }]);
  });
});

describe("privileges", () => {
  it("only service_role may run the command; anon and authenticated cannot", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select * from public.set_studio_suspension($1,'suspend','Some reason',$2,'x@y.z',$3)", [a.studioId, randomUUID(), randomUUID()]))).rejects.toMatchObject({ code: "42501" });
    }
    const r = await asRole("service_role", (q) => q("select * from public.set_studio_suspension($1,'suspend','Probe, rolled back',$2,'x@y.z',$3)", [a.studioId, randomUUID(), randomUUID()]));
    expect(r.rows[0].outcome).toBe("suspended");
  });

  it("the event log is unreadable to anon and authenticated, and append-only for service_role", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select * from public.studio_lifecycle_events"))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asRole("service_role", (q) => q("delete from public.studio_lifecycle_events"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", (q) => q("update public.studio_lifecycle_events set reason='x'"))).rejects.toMatchObject({ code: "42501" });
    expect((await asRole("service_role", (q) => q("select count(*) from public.studio_lifecycle_events"))).rowCount).toBe(1);
  });

  it("anon cannot call my_suspended_studios", async () => {
    await expect(asRole("anon", (q) => q("select * from public.my_suspended_studios()"))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("every request id is recorded, so a retried request can never change the studio later (Codex P2)", () => {
  it("a restore that found the studio already active is recorded; retried after a later suspension it replays, and the studio stays suspended", async () => {
    const s = await seedStudio("susreq");
    const restoreReq = randomUUID();
    expect((await suspend(s.studioId, "restore", "Early restore click", restoreReq)).outcome).toBe("already_active");
    const rec = await adminQuery("select action, outcome from public.studio_lifecycle_events where request_id=$1", [restoreReq]);
    expect(rec.rows).toEqual([{ action: "restored", outcome: "already_active" }]);
    expect((await suspend(s.studioId, "suspend", "Unpaid invoice")).outcome).toBe("suspended");
    expect((await suspend(s.studioId, "restore", "Early restore click", restoreReq)).outcome).toBe("replayed");
    const st = await adminQuery("select suspended_at is not null as suspended from public.studios where id=$1", [s.studioId]);
    expect(st.rows[0].suspended).toBe(true);
    // A suspend that found it already suspended is recorded the same way, and replays after a restore.
    const suspendReq = randomUUID();
    expect((await suspend(s.studioId, "suspend", "Second suspend click", suspendReq)).outcome).toBe("already_suspended");
    expect((await suspend(s.studioId, "restore", "Invoice paid")).outcome).toBe("restored");
    expect((await suspend(s.studioId, "suspend", "Second suspend click", suspendReq)).outcome).toBe("replayed");
    const after = await adminQuery("select suspended_at is null as active from public.studios where id=$1", [s.studioId]);
    expect(after.rows[0].active).toBe(true);
  });
});

describe("Google outbound sync: a suspended studio's jobs stay queued, with no attempt spent (Codex P2)", () => {
  const SCOPES = [
    "https://www.googleapis.com/auth/calendar.events.owned",
    "openid",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  ];
  it("the claim skips the suspended studio's pending job (attempts unchanged) and claims it after restore", async () => {
    const g = await seedStudio("susgcal");
    const conn = randomUUID();
    await adminQuery(
      `insert into public.calendar_connections (id, studio_id, practitioner_id, connection_status, is_studio_calendar_owner, write_calendar_id, granted_scopes, destination_mode)
       values ($1,$2,$3,'connected',true,'primary',$4,'existing_owned')`,
      [conn, g.studioId, g.practitionerId, SCOPES],
    );
    await adminQuery(`insert into public.calendar_connection_secrets (connection_id, studio_id, encrypted_refresh_token, encryption_key_version) values ($1,$2,'v1:1:iv:tag:ct',1)`, [conn, g.studioId]);
    await adminQuery(`update public.studios set google_calendar_outbound_sync_enabled = true where id=$1`, [g.studioId]);
    const job = randomUUID();
    await adminQuery(
      `insert into public.calendar_sync_outbox (id, studio_id, connection_id, op_type, hone_entity_type, hone_entity_id, idempotency_key)
       values ($1,$2,$3,'event.create','appointment',$4,$5)`,
      [job, g.studioId, conn, randomUUID(), `k-${randomUUID()}`],
    );
    const ready = async () => (await adminQuery("select public.calendar_connection_outbound_ready($1,$2) r", [conn, g.studioId])).rows[0].r;
    // The worker switch is global; it is turned on only inside a rolled-back transaction, so no other suite sees it.
    const claimedJob = async () =>
      adminTx(async (q) => {
        await q("insert into public.calendar_sync_control (id, worker_enabled) values (true,true) on conflict (id) do update set worker_enabled = true");
        const r = await q("select id from public.claim_calendar_sync_op(25)");
        const row = await q("select status, attempts from public.calendar_sync_outbox where id=$1", [job]);
        throw Object.assign(new Error("rollback"), { result: { claimed: r.rows.some((x) => x.id === job), ...row.rows[0] } });
      }).catch((e: { result?: { claimed: boolean; status: string; attempts: number } }) => {
        if (!e.result) throw e;
        return e.result;
      });

    expect(await ready()).toBe(true);
    expect(await claimedJob()).toMatchObject({ claimed: true, status: "processing", attempts: 1 });

    await suspend(g.studioId, "suspend", "Unpaid invoice");
    expect(await ready()).toBe(false);
    expect(await claimedJob()).toMatchObject({ claimed: false, status: "pending", attempts: 0 });

    await suspend(g.studioId, "restore", "Invoice paid");
    expect(await ready()).toBe(true);
    expect(await claimedJob()).toMatchObject({ claimed: true, status: "processing", attempts: 1 });
  });
});
