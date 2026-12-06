import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, asUser, closePool, resolveLocalDbUrl, seedStudio, type SeededStudio } from "./helpers/harness";

// 0420: one platform-admin command turns Front Desk on or off for ONE studio and sets its receptionist seat limit, proved on the real migrated
// database. Synthetic values only. The command is called as service_role, the way the admin server action calls it.
//
// It touches the GLOBAL 'front_desk' rollout row (the off -> pilot case needs no other studio listed), so it snapshots the key's mode and list first
// and restores them afterwards. DB files run serially (vitest.db.config.ts), so no other file sees the cleared list.

const ACTOR = { id: randomUUID(), email: "fixture-admin@example.invalid" };
const CAL_FROM = "2031-03-01T00:00:00Z";
const CAL_TO = "2031-03-10T00:00:00Z";
type Answer = { status: string; seat_limit: number; seats_active: number; seats_reserved: number; invitations_revoked: number; other_studios?: number };

let A: SeededStudio;
let B: SeededStudio;
const users: string[] = [];
let saved: { mode: string; listed: string[] } = { mode: "off", listed: [] };

const svc = (studio: string, on: boolean | null, limit: number | null, actorId: string | null = ACTOR.id, email: string | null = ACTOR.email) =>
  adminTx(async (q) => {
    await q(`set local role service_role`);
    return (await q(`select public.admin_set_studio_front_desk($1,$2,$3,$4,$5) as r`, [studio, on, limit, actorId, email])).rows[0].r as Answer;
  });
const mode = () => adminQuery(`select mode from public.platform_rollouts where key = 'front_desk'`).then((r) => r.rows[0].mode as string);
const setMode = (m: "off" | "pilot") => adminQuery(`update public.platform_rollouts set mode = $1 where key = 'front_desk'`, [m]);
const listed = () => adminQuery(`select studio_id from public.platform_rollout_studios where rollout_key = 'front_desk' order by studio_id`).then((r) => r.rows.map((x) => x.studio_id as string));
const isOn = (studio: string) => adminQuery(`select public.platform_rollout_enabled_for('front_desk', $1) as on`, [studio]).then((r) => r.rows[0].on as boolean);
const seatLimit = (studio: string) => adminQuery(`select public.front_desk_seat_limit($1) as n`, [studio]).then((r) => r.rows[0].n as number);
const grants = (studio: string) =>
  adminQuery(`select id, seats, source, reason, revoked_at, expires_at from public.studio_front_desk_seats where studio_id = $1 order by granted_at, id`, [studio]).then((r) => r.rows);
const audit = (studio: string) =>
  adminQuery(
    `select actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata, created_at
       from public.admin_action_events where studio_id = $1 order by created_at, id`,
    [studio],
  ).then((r) => r.rows);
const summaryRows = (studio: string) => audit(studio).then((rows) => rows.filter((r) => r.target_type === "front_desk"));

const authUser = async (label: string) => {
  const id = randomUUID();
  const email = `${label}-${id.slice(0, 8)}@example.invalid`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
  users.push(id);
  return { id, email };
};
const inviteAs = (studio: SeededStudio, email: string, role: "receptionist" | "practitioner") =>
  adminQuery(
    `insert into public.pending_invitations (studio_id, email, invited_by, role, display_name, status)
     values ($1, $2, $3, $4, 'Fixture', 'pending') returning id`,
    [studio.studioId, email, studio.practitionerId, role],
  ).then((r) => r.rows[0].id as string);
const inviteStatus = (id: string) => adminQuery(`select status from public.pending_invitations where id = $1`, [id]).then((r) => r.rows[0].status as string);
const addDesk = (studio: SeededStudio, u: { id: string; email: string }) =>
  adminQuery(`select public.add_studio_receptionist($1,$2,$3,'Desk',$4) as id`, [studio.studioId, studio.practitionerId, u.id, u.email]).then((r) => r.rows[0].id as string);
const accept = (userId: string) => adminQuery(`select public.admin_accept_pending_invitation($1) as r`, [userId]).then((r) => r.rows[0].r as Record<string, unknown>);
const access = (userId: string) => asUser(userId, (x) => x(`select * from public.front_desk_access()`)).then((r) => r.rows.map((row) => Object.values(row)[0] as string));
// What the owner's Settings -> Team page reads (0390): switch_on false there is what turns the receptionist invite option off and says why.
const ownerSummary = async (st: SeededStudio) =>
  (await adminQuery(`select public.owner_front_desk_summary($1,$2) as r`, [st.studioId, st.practitionerId])).rows[0].r as Record<string, unknown>;
const calendar = (userId: string, studio: string) => asUser(userId, (x) => x(`select * from public.receptionist_calendar_v2($1,$2,$3)`, [studio, CAL_FROM, CAL_TO]));

const resetStudio = async (s: SeededStudio) => {
  await adminQuery(`delete from public.pending_invitations where studio_id = $1`, [s.studioId]);
  await adminQuery(`delete from public.studio_receptionists where studio_id = $1`, [s.studioId]);
  await adminQuery(`delete from public.studio_front_desk_seats where studio_id = $1`, [s.studioId]);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'front_desk' and studio_id = $1`, [s.studioId]);
  await adminQuery(`delete from public.admin_action_events where studio_id = $1`, [s.studioId]);
};
/** A clean slate: the key OFF and NO studio on its list (the state a fresh production key is in). */
const clean = async () => {
  await resetStudio(A);
  await resetStudio(B);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'front_desk'`);
  await setMode("off");
};

beforeAll(async () => {
  saved = { mode: await mode(), listed: await listed() };
  A = await seedStudio("fdc-a", { frontDesk: false });
  B = await seedStudio("fdc-b", { frontDesk: false });
});
afterAll(async () => {
  for (const s of [A, B]) {
    if (!s) continue;
    await resetStudio(s);
    await adminQuery(`delete from public.practitioners where studio_id = $1`, [s.studioId]);
    await adminQuery(`delete from public.clients where studio_id = $1`, [s.studioId]);
    await adminQuery(`delete from public.studios where id = $1`, [s.studioId]);
  }
  for (const id of users) await adminQuery(`delete from auth.users where id = $1`, [id]);
  await adminQuery(`delete from public.admin_action_events where actor_user_id = $1`, [ACTOR.id]);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'front_desk'`);
  for (const id of saved.listed) {
    await adminQuery(
      `insert into public.platform_rollout_studios (rollout_key, studio_id) select 'front_desk', $1 where exists (select 1 from public.studios where id = $1) on conflict do nothing`,
      [id],
    );
  }
  await setMode(saved.mode as "off" | "pilot");
  await closePool();
});

describe("input and the unknown studio", () => {
  it("refuses a missing on/off, a seat limit outside 1 to 50 and a bad actor with 23514, writing nothing", async () => {
    await clean();
    for (const [on, limit, id, email] of [
      [null, 2, ACTOR.id, ACTOR.email],
      [true, 0, ACTOR.id, ACTOR.email],
      [true, 51, ACTOR.id, ACTOR.email],
      [true, 2, null, ACTOR.email],
      [true, 2, ACTOR.id, "not-an-email"],
    ] as const) {
      await expect(svc(A.studioId, on, limit, id, email), JSON.stringify([on, limit, id, email])).rejects.toMatchObject({ code: "23514" });
    }
    expect(await mode()).toBe("off");
    expect(await listed()).toEqual([]);
    expect(await grants(A.studioId)).toEqual([]);
    expect(await audit(A.studioId)).toEqual([]);
  });

  it("an unknown studio answers not_found and writes nothing, on or off", async () => {
    await clean();
    const ghost = randomUUID();
    for (const on of [true, false]) {
      expect(await svc(ghost, on, 2)).toEqual({ status: "not_found", seat_limit: 0, seats_active: 0, seats_reserved: 0, invitations_revoked: 0 });
    }
    expect(await mode()).toBe("off");
    expect(await listed()).toEqual([]);
    expect((await adminQuery(`select count(*)::int as n from public.admin_action_events where target_id = $1 or studio_id = $2`, [ghost, ghost])).rows[0].n).toBe(0);
  });
});

describe("turning Front Desk on", () => {
  it("from a key that is off: the key goes to pilot, ONLY this studio is on, its limit is N, and one summary audit row names the actor and time", async () => {
    await clean();
    const before = Date.now();
    expect(await svc(A.studioId, true, 3)).toEqual({ status: "enabled", seat_limit: 3, seats_active: 0, seats_reserved: 0, invitations_revoked: 0 });
    expect(await mode()).toBe("pilot");
    expect(await listed()).toEqual([A.studioId]);
    expect(await isOn(A.studioId)).toBe(true);
    expect(await isOn(B.studioId)).toBe(false);
    expect(await seatLimit(A.studioId)).toBe(3);
    expect(await ownerSummary(A)).toMatchObject({ status: "ok", switch_on: true, seat_limit: 3, seats_available: 3 });
    expect(await ownerSummary(B)).toMatchObject({ status: "ok", switch_on: false });
    const [g] = await grants(A.studioId);
    expect(g).toMatchObject({ seats: 3, source: "custom_agreed", reason: "Seat limit set from the studio's Front Desk control", revoked_at: null, expires_at: null });
    const rows = await summaryRows(A.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_user_id: ACTOR.id, actor_email: ACTOR.email, actor_role: "admin", studio_id: A.studioId, target_type: "front_desk", target_id: A.studioId,
      action: "front_desk_studio_enabled", outcome: "succeeded", source: "admin",
    });
    expect(rows[0].metadata).toEqual({ seat_limit_before: 0, seat_limit_after: 3, mode_before: "off", seats_active: 0, seats_reserved: 0 });
    expect(new Date(rows[0].created_at).getTime()).toBeGreaterThanOrEqual(before - 60_000);
    expect(new Date(rows[0].created_at).getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it("with no seat limit given, keeps the grants exactly as they are", async () => {
    await clean();
    expect(await svc(A.studioId, true, null)).toMatchObject({ status: "enabled", seat_limit: 0 });
    expect(await grants(A.studioId)).toEqual([]);
    expect(await isOn(A.studioId)).toBe(true);
  });

  it("is idempotent: the same request again answers unchanged, with no new grant and no audit row of any kind", async () => {
    await clean();
    await svc(A.studioId, true, 3);
    const g = await grants(A.studioId);
    const a = await audit(A.studioId);
    expect(await svc(A.studioId, true, 3)).toEqual({ status: "unchanged", seat_limit: 3, seats_active: 0, seats_reserved: 0, invitations_revoked: 0 });
    expect(await svc(A.studioId, true, null)).toMatchObject({ status: "unchanged", seat_limit: 3 });
    expect(await grants(A.studioId)).toEqual(g);
    expect(await audit(A.studioId)).toEqual(a);
  });

  it("a new seat limit revokes the live grants (rows kept) and grants one of N; receptionists are not touched", async () => {
    await clean();
    await svc(A.studioId, true, 3);
    const desk = await authUser("seat");
    const rid = await addDesk(A, desk);
    const [old] = await grants(A.studioId);
    expect(await svc(A.studioId, true, 5)).toEqual({ status: "seat_limit_set", seat_limit: 5, seats_active: 1, seats_reserved: 0, invitations_revoked: 0 });
    const all = await grants(A.studioId);
    expect(all).toHaveLength(2);
    expect(all.find((x) => x.id === old.id)?.revoked_at).not.toBeNull();
    expect(all.filter((x) => x.revoked_at === null)).toMatchObject([{ seats: 5, source: "custom_agreed" }]);
    expect(await seatLimit(A.studioId)).toBe(5);
    expect((await adminQuery(`select active from public.studio_receptionists where id = $1`, [rid])).rows[0].active).toBe(true);
    const rows = await summaryRows(A.studioId);
    expect(rows.map((r) => r.action)).toEqual(["front_desk_studio_enabled", "front_desk_studio_seat_limit_set"]);
    expect(rows[1].metadata).toEqual({ seat_limit_before: 3, seat_limit_after: 5, mode_before: "pilot", seats_active: 1, seats_reserved: 0 });
  });

  it("REFUSED while the key is off and ANOTHER studio is listed: turning the key on would switch that studio on too, so nothing is written", async () => {
    await clean();
    await svc(A.studioId, true, 2);
    await setMode("off");
    const aAudit = await audit(A.studioId);
    expect(await svc(B.studioId, true, 2)).toEqual({ status: "other_studios_listed", other_studios: 1, seat_limit: 0, seats_active: 0, seats_reserved: 0, invitations_revoked: 0 });
    expect(await mode()).toBe("off");
    expect(await listed()).toEqual([A.studioId]);
    expect(await isOn(A.studioId)).toBe(false);
    expect(await grants(B.studioId)).toEqual([]);
    expect(await audit(B.studioId)).toEqual([]);
    expect(await audit(A.studioId)).toEqual(aAudit);
    // The way out that Admin > Front desk offers: turning the listed studio off takes it off the list, and then this studio turns on alone.
    expect(await svc(A.studioId, false, null)).toMatchObject({ status: "disabled" });
    expect(await listed()).toEqual([]);
    expect(await svc(B.studioId, true, 2)).toMatchObject({ status: "enabled", seat_limit: 2 });
    expect(await listed()).toEqual([B.studioId]);
    expect(await isOn(A.studioId)).toBe(false);
  });

  it("with the key already in pilot and another studio on: only this studio is added, and the other keeps its state and its limit", async () => {
    await clean();
    await svc(A.studioId, true, 4);
    const aGrants = await grants(A.studioId);
    const aAudit = await audit(A.studioId);
    expect(await svc(B.studioId, true, 2)).toMatchObject({ status: "enabled", seat_limit: 2 });
    expect(await listed()).toEqual([A.studioId, B.studioId].sort());
    expect(await isOn(A.studioId)).toBe(true);
    expect(await grants(A.studioId)).toEqual(aGrants);
    expect(await audit(A.studioId)).toEqual(aAudit);
    expect((await summaryRows(B.studioId))[0].metadata).toMatchObject({ mode_before: "pilot", seat_limit_after: 2 });
  });
});

describe("turning Front Desk off", () => {
  it("unlists the studio, cancels its PENDING RECEPTIONIST invitations only, keeps receptionist rows and seat grants, and leaves another studio alone", async () => {
    await clean();
    await svc(A.studioId, true, 5);
    await svc(B.studioId, true, 3);
    const deskB = await authUser("off-b");
    const ridB = await addDesk(B, deskB);
    const pendB = await inviteAs(B, (await authUser("inv-b")).email, "receptionist");
    const practB = await inviteAs(B, (await authUser("prac-b")).email, "practitioner");
    const deskA = await authUser("off-a");
    await addDesk(A, deskA);
    const pendA = await inviteAs(A, (await authUser("inv-a")).email, "receptionist");
    const bGrants = await grants(B.studioId);

    expect(await svc(B.studioId, false, null)).toEqual({ status: "disabled", seat_limit: 3, seats_active: 1, seats_reserved: 0, invitations_revoked: 1 });
    expect(await listed()).toEqual([A.studioId]);
    expect(await mode()).toBe("pilot");
    expect(await isOn(B.studioId)).toBe(false);
    expect(await inviteStatus(pendB)).toBe("revoked");
    expect(await inviteStatus(practB)).toBe("pending");
    expect((await adminQuery(`select active from public.studio_receptionists where id = $1`, [ridB])).rows[0].active).toBe(true);
    expect(await grants(B.studioId)).toEqual(bGrants);
    expect(await seatLimit(B.studioId)).toBe(3);
    expect(await ownerSummary(B)).toMatchObject({ status: "ok", switch_on: false });
    // the other studio
    expect(await isOn(A.studioId)).toBe(true);
    expect(await inviteStatus(pendA)).toBe("pending");
    expect(await access(deskA.id)).toEqual([A.studioId]);
    const rows = await summaryRows(B.studioId);
    expect(rows.at(-1)).toMatchObject({ action: "front_desk_studio_disabled", actor_user_id: ACTOR.id, actor_email: ACTOR.email, target_type: "front_desk", target_id: B.studioId, outcome: "succeeded" });
    expect(rows.at(-1)?.metadata).toEqual({ receptionists_active: 1, invitations_revoked: 1, seat_limit: 3 });
  });

  it("already off with nothing pending answers unchanged and writes no audit row", async () => {
    await clean();
    expect(await svc(B.studioId, false, null)).toEqual({ status: "unchanged", seat_limit: 0, seats_active: 0, seats_reserved: 0, invitations_revoked: 0 });
    await svc(B.studioId, true, 2);
    await svc(B.studioId, false, null);
    const a = await audit(B.studioId);
    expect(await svc(B.studioId, false, null)).toMatchObject({ status: "unchanged", seat_limit: 2 });
    expect(await audit(B.studioId)).toEqual(a);
  });

  it("an ALREADY-OPEN receptionist session is refused on its next call, and works again when Front Desk is turned back on", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const desk = await authUser("open");
    await addDesk(B, desk);
    // One connection that stays open across the switch, signed in as the receptionist for the whole session (not per transaction).
    const session = new Client({ connectionString: resolveLocalDbUrl() });
    await session.connect();
    try {
      await session.query(`set role authenticated`);
      await session.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: desk.id, role: "authenticated" })]);
      const ids = async () => (await session.query(`select * from public.front_desk_access()`)).rows.map((row) => Object.values(row)[0] as string);
      expect(await ids()).toEqual([B.studioId]);
      await expect(session.query(`select * from public.receptionist_calendar_v2($1,$2,$3)`, [B.studioId, CAL_FROM, CAL_TO])).resolves.toBeTruthy();

      await svc(B.studioId, false, null);
      expect(await ids()).toEqual([]);
      await expect(session.query(`select * from public.receptionist_calendar_v2($1,$2,$3)`, [B.studioId, CAL_FROM, CAL_TO])).rejects.toMatchObject({ code: "42501" });

      await svc(B.studioId, true, null);
      expect(await ids()).toEqual([B.studioId]);
      await expect(session.query(`select * from public.receptionist_calendar_v2($1,$2,$3)`, [B.studioId, CAL_FROM, CAL_TO])).resolves.toBeTruthy();
    } finally {
      await session.end();
    }
  });

  it("a pending invitee cannot obtain desk access after the switch-off, and is not let in by switching it back on", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const u = await authUser("late");
    await inviteAs(B, u.email, "receptionist");
    await svc(B.studioId, false, null);
    expect(await accept(u.id)).toMatchObject({ status: "no_invitation" });
    expect(await access(u.id)).toEqual([]);
    await expect(calendar(u.id, B.studioId)).rejects.toMatchObject({ code: "42501" });
    await svc(B.studioId, true, null);
    expect(await accept(u.id)).toMatchObject({ status: "no_invitation" });
    expect(await access(u.id)).toEqual([]);
    expect((await adminQuery(`select count(*)::int as n from public.studio_receptionists where studio_id = $1 and user_id = $2`, [B.studioId, u.id])).rows[0].n).toBe(0);
  });

  it("a switch-off racing an accept never deadlocks and never leaves the invitee with desk access", async () => {
    for (let round = 0; round < 5; round++) {
      await clean();
      await svc(B.studioId, true, 2);
      const u = await authUser(`race${round}`);
      await inviteAs(B, u.email, "receptionist");
      const [acc, off] = await Promise.allSettled([accept(u.id), svc(B.studioId, false, null)]);
      expect(off.status, `round ${round}: the switch-off`).toBe("fulfilled");
      if (acc.status === "rejected") expect(String(acc.reason?.message), `round ${round}: the accept`).toContain("front_desk_not_enabled");
      for (const r of [acc, off]) if (r.status === "rejected") expect(r.reason?.code).not.toBe("40P01");
      expect(await isOn(B.studioId)).toBe(false);
      expect(await access(u.id), `round ${round}`).toEqual([]);
      await expect(calendar(u.id, B.studioId)).rejects.toMatchObject({ code: "42501" });
    }
  });
});

// 0420 LOCK ORDER (the architecture review of the 0420 concurrency family, after two Codex P2s). Every path, each in its own connection:
//   switch-off: the front_desk rollout row FOR UPDATE -> the studio's listing row (delete) -> the rows of the invitations it cancels; NEVER the seat lock.
//   inviter (a receptionist invitation ENTERING 'pending'): the rollout row FOR SHARE -> the listing row FOR SHARE -> the seat lock (0390, last).
//   accept: its invitation row FOR UPDATE (0141) -> the seat lock (0390, last); it never locks the rollout or listing row.
// So the switch-off waits for an in-flight inviter, a later inviter waits for the switch-off and is refused, and an accept never waits for anything the
// switch-off holds while the switch-off waits for its row: no cycle.
const INSERT_INVITE = `insert into public.pending_invitations (studio_id, email, invited_by, role, display_name, status)
                       values ($1, $2, $3, 'receptionist', 'Fixture', 'pending') returning id`;
const SEAT_LOCK = `select pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || $1::text, 0))`;
const pendingReceptionistInvites = (studio: string) =>
  adminQuery(`select count(*)::int as n from public.pending_invitations where studio_id = $1 and role = 'receptionist' and status = 'pending'`, [studio]).then(
    (r) => r.rows[0].n as number,
  );
const receptionistRows = (studio: string, userId: string) =>
  adminQuery(`select count(*)::int as n from public.studio_receptionists where studio_id = $1 and user_id = $2`, [studio, userId]).then((r) => r.rows[0].n as number);
/**
 * Resolves "blocked" once another backend whose query matches `like` waits on a lock (any heavyweight lock; `advisory` narrows it to the seat lock),
 * "settled" once `p` has settled, or "timeout" (bounded).
 */
const blockedOrSettled = async (p: Promise<unknown>, like: string, waitEvent: "any" | "advisory" = "any") => {
  let settled = false;
  p.then(() => (settled = true), () => (settled = true));
  const deadline = Date.now() + 10_000;
  while (!settled && Date.now() < deadline) {
    const waiting = await adminQuery(
      `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and ($2 = 'any' or wait_event = $2) and query like $1`,
      [like, waitEvent],
    );
    if (waiting.rows[0].n > 0) return "blocked";
    await new Promise((r) => setTimeout(r, 25));
  }
  return settled ? "settled" : "timeout";
};
const connect = async () => {
  const c = new Client({ connectionString: resolveLocalDbUrl() });
  await c.connect();
  return c;
};
const closeAll = async (cs: Client[]) => {
  for (const c of cs) {
    await c.query("rollback").catch(() => undefined);
    await c.end().catch(() => undefined);
  }
};
const settle = <T>(p: Promise<T>) => p.then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));

describe("turning Front Desk off while a receptionist invitation is being created (two connections)", () => {
  it("an invitation that passed the guard BEFORE the switch-off committed is cancelled too: the switch-off waits for it", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const u = await authUser("inflight");
    const inviter = await connect();
    try {
      await inviter.query("begin");
      // Passed the guard: it saw Front Desk on and now holds the studio's rollout and listing rows (FOR SHARE) and its seat lock until it commits.
      const inviteId = (await inviter.query(INSERT_INVITE, [B.studioId, u.email, B.practitionerId])).rows[0].id as string;
      const off = svc(B.studioId, false, null);
      expect(await blockedOrSettled(off, "%admin_set_studio_front_desk%")).toBe("blocked");
      await inviter.query("commit");
      const answer = await off;
      expect(await inviteStatus(inviteId)).toBe("revoked");
      expect(answer).toMatchObject({ status: "disabled", seats_reserved: 0, invitations_revoked: 1 });
      expect(await pendingReceptionistInvites(B.studioId)).toBe(0);
      expect(await isOn(B.studioId)).toBe(false);
    } finally {
      await closeAll([inviter]);
    }
  });

  it("an invitation attempted WHILE the switch-off is still open waits for it, then is refused front_desk_not_enabled", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const u = await authUser("during");
    const admin = await connect();
    try {
      // The switch-off has run but not committed: it holds the rollout row and has deleted the studio's listing row.
      await admin.query("begin");
      await admin.query("set local role service_role");
      const answer = (await admin.query(`select public.admin_set_studio_front_desk($1,false,null,$2,$3) as r`, [B.studioId, ACTOR.id, ACTOR.email])).rows[0]
        .r as Answer;
      expect(answer.status).toBe("disabled");
      const invite = adminQuery(INSERT_INVITE, [B.studioId, u.email, B.practitionerId]);
      expect(await blockedOrSettled(invite, "%insert into public.pending_invitations%")).toBe("blocked");
      await admin.query("commit");
      await expect(invite).rejects.toMatchObject({ code: "P0001", message: "front_desk_not_enabled" });
      expect(await pendingReceptionistInvites(B.studioId)).toBe(0);
    } finally {
      await closeAll([admin]);
    }
  });
});

describe("0420 lock order: switch-off, inviter and accept never form a cycle", () => {
  it("the switch-off never requests the seat lock: it completes while another transaction holds that lock", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const holder = await connect();
    try {
      await holder.query("begin");
      await holder.query(SEAT_LOCK, [B.studioId]);
      const off = svc(B.studioId, false, null);
      expect(await blockedOrSettled(off, "%admin_set_studio_front_desk%", "advisory")).toBe("settled");
      expect(await off).toMatchObject({ status: "disabled" });
      expect(await isOn(B.studioId)).toBe(false);
    } finally {
      await closeAll([holder]);
    }
  });

  it("an accept of a late-committed invitation and a switch-off waiting behind the seat lock never deadlock, and nothing is left pending", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const u = await authUser("cycle");
    const [inviter, queued, admin, accepter] = await Promise.all([connect(), connect(), connect(), connect()]);
    try {
      // 1. The inviter passes the guard and holds the seat lock until it commits.
      await inviter.query("begin");
      const inviteId = (await inviter.query(INSERT_INVITE, [B.studioId, u.email, B.practitionerId])).rows[0].id as string;
      // 2. A third transaction queues for the seat lock behind it.
      await queued.query("begin");
      const queuedLock = settle(queued.query(SEAT_LOCK, [B.studioId]));
      expect(await blockedOrSettled(queuedLock, "%hone:front-desk-seats:%")).toBe("blocked");
      // 3. The switch-off starts and waits (behind the inviter).
      await admin.query("begin");
      await admin.query("set local role service_role");
      const off = settle(admin.query(`select public.admin_set_studio_front_desk($1,false,null,$2,$3) as r`, [B.studioId, ACTOR.id, ACTOR.email]));
      expect(await blockedOrSettled(off, "%admin_set_studio_front_desk%")).toBe("blocked");
      // 4. The inviter commits: the invitation is now visible. The queued transaction takes the seat lock. The switch-off then either finishes
      //    its statement (0420's order: it never asks for the seat lock) or, in the earlier order, waits for the seat lock after its first cancel.
      //    Wait for one of the two, so the accept below always starts after the switch-off has reached the invitation.
      await inviter.query("commit");
      expect((await queuedLock).ok).toBe(true);
      expect(await blockedOrSettled(off, "%admin_set_studio_front_desk%", "advisory")).not.toBe("timeout");
      // 5. The invitee accepts: the accept takes its invitation row, then needs the seat lock.
      const acc = settle(accepter.query(`select public.admin_accept_pending_invitation($1) as r`, [u.id]));
      await blockedOrSettled(acc, "%admin_accept_pending_invitation%");
      // 6. The queued transaction releases the seat lock.
      await queued.query("commit");
      const offResult = await off;
      if (offResult.ok) await admin.query("commit");
      else await admin.query("rollback");
      const accResult = await acc;
      for (const r of [offResult, accResult]) if (!r.ok) expect((r.error as { code?: string }).code, String((r.error as Error).message)).not.toBe("40P01");
      expect(offResult.ok).toBe(true);
      expect(offResult.ok && (offResult.value.rows[0].r as Answer)).toMatchObject({ status: "disabled", invitations_revoked: 1 });
      expect(accResult.ok && accResult.value.rows[0].r).toMatchObject({ status: "no_invitation" });
      expect(await inviteStatus(inviteId)).toBe("revoked");
      expect(await pendingReceptionistInvites(B.studioId)).toBe(0);
      expect(await receptionistRows(B.studioId, u.id)).toBe(0);
      expect(await access(u.id)).toEqual([]);
    } finally {
      await closeAll([inviter, queued, admin, accepter]);
    }
  });

  it("an accept that commits just BEFORE the switch-off cancels leaves a receptionist the switch-off then shuts out, and nothing pending", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const u = await authUser("first");
    const inviteId = await inviteAs(B, u.email, "receptionist");
    const accepter = await connect();
    try {
      await accepter.query("begin");
      expect((await accepter.query(`select public.admin_accept_pending_invitation($1) as r`, [u.id])).rows[0].r).toMatchObject({ status: "linked" });
      // The switch-off reaches the accepted (uncommitted) invitation row and waits for it; the accept never waits for the switch-off.
      const off = svc(B.studioId, false, null);
      expect(await blockedOrSettled(off, "%admin_set_studio_front_desk%")).toBe("blocked");
      await accepter.query("commit");
      expect(await off).toMatchObject({ status: "disabled", invitations_revoked: 0 });
      expect(await inviteStatus(inviteId)).toBe("accepted");
      expect(await pendingReceptionistInvites(B.studioId)).toBe(0);
      // What the desk gate reads (lib/desk/entry.ts receptionistRefusal): an ACTIVE receptionist row, no studio in front_desk_access(), and the switch
      // read false for the studio, which is the "front_desk_off" reason ("Front Desk is off for this studio", tests/app/no-access-front-desk-off.test.ts).
      expect((await adminQuery(`select active from public.studio_receptionists where studio_id = $1 and user_id = $2`, [B.studioId, u.id])).rows).toEqual([
        { active: true },
      ]);
      expect(await access(u.id)).toEqual([]);
      expect(await isOn(B.studioId)).toBe(false);
      await expect(calendar(u.id, B.studioId)).rejects.toMatchObject({ code: "42501" });
    } finally {
      await closeAll([accepter]);
    }
  });
});

// Front Desk is also off for every studio when the KEY leaves pilot (0362 set_platform_rollout_mode, the platform-wide pause). 0390 refuses mode 'all'
// for this key, so "on" is always "pilot AND listed", and the listing row always exists for a studio that is on.
describe("0420 lock order: the key's mode changing while a receptionist invitation is being created", () => {
  const setModeAs = (q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>, m: string) =>
    q(`select public.set_platform_rollout_mode('front_desk', $1, $2, $3) as r`, [m, ACTOR.id, ACTOR.email]);

  it("the key can never be put in mode 'all'", async () => {
    await clean();
    await expect(
      adminTx(async (q) => {
        await q(`set local role service_role`);
        return setModeAs(q, "all");
      }),
    ).rejects.toMatchObject({ code: "23514", constraint: "platform_rollouts_front_desk_mode_check" });
    expect(await mode()).toBe("off");
  });

  it("an invitation attempted WHILE the key is being paused waits for the pause, then is refused front_desk_not_enabled", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const u = await authUser("pause");
    const admin = await connect();
    try {
      await admin.query("begin");
      await admin.query("set local role service_role");
      expect((await setModeAs((sql, params) => admin.query(sql, params), "off")).rows[0].r).toBe("changed");
      const invite = adminQuery(INSERT_INVITE, [B.studioId, u.email, B.practitionerId]);
      expect(await blockedOrSettled(invite, "%insert into public.pending_invitations%")).toBe("blocked");
      await admin.query("commit");
      await expect(invite).rejects.toMatchObject({ code: "P0001", message: "front_desk_not_enabled" });
      expect(await pendingReceptionistInvites(B.studioId)).toBe(0);
    } finally {
      await closeAll([admin]);
    }
  });

  it("a pause waits for an in-flight invitation; an invitation pending at the pause cannot be accepted while the key is paused", async () => {
    await clean();
    await svc(B.studioId, true, 2);
    const u = await authUser("paused");
    const inviter = await connect();
    try {
      await inviter.query("begin");
      const inviteId = (await inviter.query(INSERT_INVITE, [B.studioId, u.email, B.practitionerId])).rows[0].id as string;
      const pause = adminTx(async (q) => {
        await q(`set local role service_role`);
        return setModeAs(q, "off");
      });
      expect(await blockedOrSettled(pause, "%set_platform_rollout_mode%")).toBe("blocked");
      await inviter.query("commit");
      expect((await pause).rows[0].r).toBe("changed");
      expect(await mode()).toBe("off");
      // The platform-wide pause (0362) has never cancelled invitations: it closes every desk and refuses every accept until the key is back in pilot.
      expect(await inviteStatus(inviteId)).toBe("pending");
      await expect(accept(u.id)).resolves.toMatchObject({ status: "front_desk_off" });
      expect(await inviteStatus(inviteId)).toBe("pending");
      expect(await receptionistRows(B.studioId, u.id)).toBe(0);
      expect(await access(u.id)).toEqual([]);
    } finally {
      await closeAll([inviter]);
    }
  });
});

describe("who can call it", () => {
  it("service_role only: anon and authenticated are refused with 42501", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (x) => x(`select public.admin_set_studio_front_desk($1,true,2,$2,$3)`, [A.studioId, ACTOR.id, ACTOR.email]))).rejects.toMatchObject({ code: "42501" });
    }
    const can = await adminQuery(
      `select r, has_function_privilege(r, 'public.admin_set_studio_front_desk(uuid,boolean,integer,uuid,text)', 'execute') as x
         from unnest(array['anon','authenticated','service_role']) r order by r`,
    );
    expect(can.rows).toEqual([{ r: "anon", x: false }, { r: "authenticated", x: false }, { r: "service_role", x: true }]);
  });
});

// The down and the up again, on the real database, inside ONE transaction that is always rolled back (nothing is left behind). The files' own
// begin/commit are removed so they run inside it; every other statement runs as written.
describe("the down restores the 0390 guard byte for byte, and the up applies again", () => {
  it("down: the guard's md5 is 0390's and the command is gone; up again: the 0420 guard and command are back", async () => {
    const inTx = (f: string) => readFileSync(f, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
    const c = await connect();
    const guardMd5 = async () =>
      (await c.query(`select md5(p.prosrc) as m from pg_proc p where p.oid = 'public.pending_invitations_front_desk_guard()'::regprocedure`)).rows[0].m as string;
    const command = async () =>
      (await c.query(`select to_regprocedure('public.admin_set_studio_front_desk(uuid,boolean,integer,uuid,text)') is not null as present`)).rows[0].present as boolean;
    const triggerUsesGuard = async () =>
      (
        await c.query(`select count(*)::int as n from pg_trigger t where t.tgname = 'pending_invitations_front_desk_guard_trg'
                         and t.tgrelid = 'public.pending_invitations'::regclass and t.tgfoid = 'public.pending_invitations_front_desk_guard()'::regprocedure`)
      ).rows[0].n as number;
    try {
      await c.query("begin");
      const md5Up = await guardMd5();
      expect(md5Up).not.toBe("aeb1bd787b424712cbde73f83c87cff4");
      expect(await command()).toBe(true);
      await c.query(inTx("supabase/rollbacks/0420_front_desk_studio_control.down.sql"));
      expect(await guardMd5()).toBe("aeb1bd787b424712cbde73f83c87cff4");
      expect(await command()).toBe(false);
      expect(await triggerUsesGuard()).toBe(1);
      await c.query(inTx("supabase/migrations/0420_front_desk_studio_control.sql"));
      expect(await guardMd5()).toBe(md5Up);
      expect(await command()).toBe(true);
      expect(await triggerUsesGuard()).toBe(1);
    } finally {
      await c.query("rollback").catch(() => undefined);
      await c.end().catch(() => undefined);
    }
  });
});
