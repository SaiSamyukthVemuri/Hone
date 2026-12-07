// GOLDEN DB-WRITE PROOF: public-booking, treatment-memory and self-manage (scripts/golden-paths.mjs `dbWrites`).
//
// The spec is tests/golden/models/appointment.model.ts. The unit lane proves the MODEL holds its invariants over every
// reachable state; this file proves the REAL database writes stay inside that model. Each test drives the shipped
// commands on a seeded local studio, reads the rows back after every step, projects them into the model's World and
// asserts that (1) every model invariant holds, (2) every status change is an edge the model can take, and (3) a
// transition the model refuses is refused by the database with no write at all.
//
// PROJECTION (the model's World has no column for some of its fields; each choice is stated here):
//   slot ........ the model has two slots. Each fixture uses exactly two bookable start times, TA -> "A", TB -> "B".
//                 `timePasses` moves one confirmed row into the past (below); that row keeps the slot it was booked in.
//   past ........ "the start had passed WHEN the row took its current status". confirmed: starts_at <= now();
//                 completed / no_show: starts_at <= the marked_* audit row; cancelled: starts_at <= cancelled_at.
//                 Reading starts_at <= now() for a terminal row would read time passing on a cancelled visit, which the
//                 model (rightly) never does, as a client cancelling after the start.
//   cancelledBy . cancelled_by: 'client' -> "client", any other role word -> "staff", null -> null.
//   kind ........ cancellation_kind = 'rescheduled'.
//   from / to ... rescheduled_from_appointment_id / rescheduled_to_appointment_id, as indexes into this test's rows.
//   charted ..... a live (deleted_at is null) sessions row carries the appointment_id.
//   tokenLive ... no column. The token commands act on a row iff its cancellation_token_hash matches AND the row is
//                 'confirmed' (0234 public_cancel_appointment_with_token, reschedule_appointment_v3); the start-time gate
//                 is the model's separate `past` guard. So tokenLive := hash present and status = 'confirmed'.
//                 Because that makes CancelledTokenIsDead hold by construction, every cancelled row is ALSO probed with
//                 the real commands below (expectTokenDead), which is the behavioural form of the same invariant.
//
// `timePasses` is the one write no command makes: the clock moving. It is simulated by moving ONE confirmed row's
// starts_at/ends_at into the past as the table owner (status is untouched, so the 0175 transition trigger is not
// involved). Terminal rows are never moved, exactly as the model's timePasses only touches a confirmed visit.
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asUser, closePool } from "./helpers/harness";
import { check } from "../golden/machine";
import { STATUSES, appointmentModel as model, statusesOf, type Appt, type World } from "../golden/models/appointment.model";

afterAll(async () => {
  await closePool();
});

// Every status edge the model can take, from its own exhaustive exploration.
const ALLOWED_EDGES = check(model, { statusOf: statusesOf }).edges;

const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
// Millisecond-clean whole UTC hours relative to today; create_public_appointment accepts only exact hourly candidates
// inside the studio's horizon (3 months below).
function at(days: number, hh: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hh, 0, 0, 0);
  return d.toISOString();
}
const REASON = "Recorded by mistake, client confirmed by phone";

type Fixture = { studioId: string; ownerUserId: string; ownerId: string; clientId: string; otherClientId: string; serviceId: string; TA: string; TB: string };

async function seedFixture(label: string): Promise<Fixture> {
  const studioId = randomUUID();
  const ownerUserId = randomUUID();
  const ownerId = randomUUID();
  const clientId = randomUUID();
  const otherClientId = randomUUID();
  const serviceId = randomUUID();
  const tag = `golden-${label}-${studioId.slice(0, 8)}`;
  const ownerEmail = `${tag}-owner@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [ownerUserId, ownerEmail]);
  // buffer 0 and capacity off (default): the only reason a booking can collide is the same slot.
  await adminQuery(
    `insert into public.studios (id, name, owner_email, timezone, buffer_minutes, slug, public_booking_horizon_months)
     values ($1, $2, $3, 'UTC', 0, $4, 3)`,
    [studioId, `Golden ${label}`, ownerEmail, tag],
  );
  // Exactly one active owner: create_public_appointment derives the practitioner from it.
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
     values ($1, $2, $3, $4, $5, 'owner', true)`,
    [ownerId, studioId, ownerUserId, `Owner ${label}`, ownerEmail],
  );
  for (const [id, n] of [[clientId, "one"], [otherClientId, "two"]] as const) {
    await adminQuery(`insert into public.clients (id, studio_id, name, email) values ($1, $2, $3, $4)`, [id, studioId, `Client ${n}`, `${tag}-${n}@harness.local`]);
  }
  await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1, $2, 'Consultation', 60, 0, true)`,
    [serviceId, studioId],
  );
  await adminQuery(
    `insert into public.studio_availability_default (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
     select $1, g, true, '00:00', '23:59', null from generate_series(0, 6) g`,
    [studioId],
  );
  return { studioId, ownerUserId, ownerId, clientId, otherClientId, serviceId, TA: at(10, 10), TB: at(11, 10) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The tracked rows of one fixture, in creation order (the model's appointment index), and their projection.
// ---------------------------------------------------------------------------------------------------------------------
type Track = { f: Fixture; ids: string[]; slotOf: Map<string, "A" | "B">; hashOf: Map<string, string>; moved: Set<string> };
const track = (f: Fixture): Track => ({ f, ids: [], slotOf: new Map(), hashOf: new Map(), moved: new Set() });

function adopt(t: Track, id: string, hash: string, startsAt: string) {
  const slot = startsAt === t.f.TA ? "A" : startsAt === t.f.TB ? "B" : null;
  expect(slot, `appointment ${id} starts at ${startsAt}, outside the model's two slots`).not.toBeNull();
  t.ids.push(id);
  t.slotOf.set(id, slot!);
  t.hashOf.set(id, hash);
}

type Row = {
  id: string;
  status: string;
  starts_at: Date;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancellation_kind: string | null;
  rescheduled_from_appointment_id: string | null;
  rescheduled_to_appointment_id: string | null;
  cancellation_token_hash: string | null;
  charted: boolean;
  outcome_at: Date | null;
  db_now: Date;
};

async function project(t: Track): Promise<World> {
  // Every appointment of the studio must be one this test tracks: an untracked row would escape the projection.
  const all = await adminQuery(`select id from public.appointments where studio_id = $1`, [t.f.studioId]);
  expect(all.rows.map((r) => r.id as string).sort(), "every appointment in the studio is tracked").toEqual([...t.ids].sort());
  if (t.ids.length === 0) return { appts: [] };
  const r = await adminQuery(
    `select a.id, a.status, a.starts_at, a.cancelled_at, a.cancelled_by, a.cancellation_kind,
            a.rescheduled_from_appointment_id, a.rescheduled_to_appointment_id, a.cancellation_token_hash,
            exists (select 1 from public.sessions s where s.appointment_id = a.id and s.deleted_at is null) as charted,
            (select max(x.created_at) from public.appointment_audit x
              where x.appointment_id = a.id and x.action in ('marked_complete', 'marked_no_show')) as outcome_at,
            now() as db_now
       from public.appointments a where a.id = any($1::uuid[])`,
    [t.ids],
  );
  const byId = new Map((r.rows as Row[]).map((x) => [x.id, x]));
  const index = (id: string | null) => {
    if (id === null) return null;
    const i = t.ids.indexOf(id);
    expect(i, `linked appointment ${id} is tracked`).toBeGreaterThanOrEqual(0);
    return i;
  };
  const appts: Appt[] = t.ids.map((id) => {
    const x = byId.get(id)!;
    expect(STATUSES as readonly string[], `status of ${id}`).toContain(x.status);
    const status = x.status as Appt["status"];
    const when = status === "confirmed" ? x.db_now : status === "cancelled" ? x.cancelled_at : x.outcome_at;
    expect(when, `${id} (${status}) has the timestamp its status implies`).not.toBeNull();
    if (!t.moved.has(id)) expect(x.starts_at.toISOString(), `${id} is still at its booked slot time`).toBe(t.slotOf.get(id) === "A" ? t.f.TA : t.f.TB);
    return {
      status,
      slot: t.slotOf.get(id)!,
      past: x.starts_at.getTime() <= when!.getTime(),
      cancelledBy: x.cancelled_by === null ? null : x.cancelled_by === "client" ? "client" : "staff",
      kind: x.cancellation_kind === "rescheduled" ? "rescheduled" : null,
      from: index(x.rescheduled_from_appointment_id),
      to: index(x.rescheduled_to_appointment_id),
      charted: x.charted,
      tokenLive: x.cancellation_token_hash !== null && status === "confirmed",
    };
  });
  return { appts };
}

/** Every invariant holds, and every status change from `before` is an edge the model can take. */
function expectInModel(before: World, after: World, step: string) {
  for (const inv of model.invariants) expect(inv.holds(after), `${step}: invariant ${inv.name}\n${JSON.stringify(after)}`).toBe(true);
  const b = statusesOf(before);
  const a = statusesOf(after);
  expect(a.length, `${step}: rows are never removed`).toBeGreaterThanOrEqual(b.length);
  b.forEach((s, i) => {
    if (s !== a[i]) expect(ALLOWED_EDGES.has(`${s}->${a[i]}`), `${step}: edge ${s}->${a[i]} is in the model`).toBe(true);
  });
}

/** Run one write and check the projected world it leaves. Returns the new world. */
async function step(t: Track, before: World, name: string, run: () => Promise<void>): Promise<World> {
  await run();
  const after = await project(t);
  expectInModel(before, after, name);
  return after;
}

/** Byte-for-byte state of every tracked row plus the studio's audit and session counts. */
async function snapshot(t: Track): Promise<string> {
  const r = await adminQuery(
    `select coalesce(jsonb_agg(to_jsonb(a) order by a.id), '[]'::jsonb) as rows,
            (select count(*) from public.appointment_audit x where x.studio_id = $1)::int as audits,
            (select count(*) from public.sessions s where s.studio_id = $1)::int as sessions,
            (select count(*) from public.appointments y where y.studio_id = $1)::int as appts
       from public.appointments a where a.studio_id = $1`,
    [t.f.studioId],
  );
  return JSON.stringify(r.rows[0]);
}

/** A refused command: it reports `refused` (or raises), and nothing at all changed. */
async function expectRefused(t: Track, name: string, run: () => Promise<string>, refused: RegExp) {
  const before = await snapshot(t);
  let outcome: string;
  try {
    outcome = await run();
  } catch (e) {
    outcome = `raised: ${(e as Error).message}`;
  }
  expect(outcome, `${name} is refused`).toMatch(refused);
  expect(await snapshot(t), `${name} wrote nothing`).toBe(before);
}

// ---------------------------------------------------------------------------------------------------------------------
// The real commands, called as the application calls them.
// ---------------------------------------------------------------------------------------------------------------------
async function policyHash(studioId: string): Promise<string> {
  const r = await adminQuery(
    `select encode(extensions.digest(coalesce(cancellation_policy_text, '') || E'\\n---\\n' || coalesce(no_show_policy_text, ''), 'sha256'), 'hex') as h
       from public.studios where id = $1`,
    [studioId],
  );
  return r.rows[0].h as string;
}

async function book(t: Track, client: string, startsAt: string): Promise<{ result: string; id: string | null; hash: string }> {
  const hash = hash64();
  const r = await adminQuery(`select * from public.create_public_appointment($1, $2, $3, $4::timestamptz, $5, null, null)`, [t.f.studioId, client, t.f.serviceId, startsAt, hash]);
  return { result: r.rows[0].result as string, id: (r.rows[0].appointment_id as string | null) ?? null, hash };
}

async function cancelByToken(t: Track, hash: string): Promise<string> {
  const r = await adminQuery(`select * from public.public_cancel_appointment_with_token($1, $2, $3, $4, $5, $6, $7)`, [
    hash, "schedule_conflict", "Schedule conflict", "", true, true, await policyHash(t.f.studioId),
  ]);
  return r.rows[0].result as string;
}

async function rescheduleByToken(t: Track, id: string, hash: string, startsAt: string): Promise<{ result: string; newId: string | null; newHash: string }> {
  const newHash = hash64();
  const r = await adminQuery(`select * from public.reschedule_appointment_v3($1, $2, $3::timestamptz, $4, $5, $6)`, [id, hash, startsAt, newHash, true, await policyHash(t.f.studioId)]);
  return { result: r.rows[0].result as string, newId: (r.rows[0].new_appointment_id as string | null) ?? null, newHash };
}

const markComplete = (t: Track, id: string) => adminQuery(`select public.mark_appointment_complete($1, $2, $3)`, [id, t.f.studioId, t.f.ownerId]);
const staffCancel = async (t: Track, id: string) =>
  (await adminQuery(`select public.practitioner_cancel_appointment($1, $2, $3, $4) as result`, [id, t.f.studioId, t.f.ownerId, "studio closed"])).rows[0].result as string;
const revert = async (t: Track, id: string, expected: string) =>
  (await adminQuery(`select public.revert_appointment_outcome($1, $2, $3, $4, $5) as code`, [id, t.f.studioId, t.f.ownerUserId, expected, REASON])).rows[0].code as string;
const startSession = (t: Track, id: string) =>
  asUser(t.f.ownerUserId, (q) => q(`select * from public.start_session($1, 'electrolysis', $2, 90, $3)`, [t.f.clientId, id, t.f.studioId]));

/** The model's timePasses: one confirmed row's start moves into the past. */
async function timePasses(t: Track, id: string) {
  const r = await adminQuery(
    `update public.appointments set starts_at = starts_at - interval '30 days', ends_at = ends_at - interval '30 days'
      where id = $1 and status = 'confirmed' returning id`,
    [id],
  );
  expect(r.rowCount, "timePasses moves a confirmed row only").toBe(1);
  t.moved.add(id);
}

/** What each token command WOULD return for this row now, observed in a transaction that is always rolled back. */
async function tokenProbe(t: Track, id: string): Promise<{ cancel: string; reschedule: string }> {
  const hash = t.hashOf.get(id)!;
  const policy = await policyHash(t.f.studioId);
  const probe = async (sql: string, params: unknown[]) => {
    let result = "";
    await adminTx(async (q) => {
      result = (await q(sql, params)).rows[0].result as string;
      throw new Error("rollback");
    }).catch((e: Error) => {
      if (e.message !== "rollback") throw e;
    });
    return result;
  };
  return {
    cancel: await probe(`select * from public.public_cancel_appointment_with_token($1, 'x', 'x', '', true, true, $2)`, [hash, policy]),
    reschedule: await probe(`select * from public.reschedule_appointment_v3($1, $2, $3::timestamptz, $4, true, $5)`, [id, hash, at(12, 10), hash64(), policy]),
  };
}

/** CancelledTokenIsDead, behaviourally: neither token command can act on a cancelled row. */
async function expectTokenDead(t: Track, id: string) {
  const p = await tokenProbe(t, id);
  expect(p.cancel, `cancel by the token of ${id}`).not.toBe("cancelled");
  expect(p.reschedule, `reschedule by the token of ${id}`).not.toBe("success");
}

// =====================================================================================================================

describe("golden appointment writes: book, self-reschedule, time passes, complete, chart", () => {
  it("every real write stays inside the appointment model", async () => {
    const t = track(await seedFixture("main"));
    let w = await project(t);

    // publicBook into slot A.
    let first!: { result: string; id: string | null; hash: string };
    w = await step(t, w, "publicBook A", async () => {
      first = await book(t, t.f.clientId, t.f.TA);
      expect(first.result).toBe("created");
      adopt(t, first.id!, first.hash, t.f.TA);
    });
    expect(w.appts.map((a) => a.status)).toEqual(["confirmed"]);

    // A second booking of the taken slot is refused (NoDoubleBooking), with no row.
    await expectRefused(t, "publicBook A again", async () => (await book(t, t.f.otherClientId, t.f.TA)).result, /^(?!created$)/);

    // clientRescheduleByToken A -> B: the original is cancelled(kind rescheduled), the successor confirmed, linked both ways.
    let moved!: { result: string; newId: string | null; newHash: string };
    w = await step(t, w, "clientRescheduleByToken A->B", async () => {
      moved = await rescheduleByToken(t, first.id!, first.hash, t.f.TB);
      expect(moved.result).toBe("success");
      adopt(t, moved.newId!, moved.newHash, t.f.TB);
    });
    expect(w.appts[0]).toMatchObject({ status: "cancelled", cancelledBy: "client", kind: "rescheduled", to: 1 });
    expect(w.appts[1]).toMatchObject({ status: "confirmed", from: 0 });

    // The rescheduled original's token is dead for both commands, and the repair command will not reopen it.
    await expectTokenDead(t, first.id!);
    await expectRefused(t, "revert the rescheduled original", () => revert(t, first.id!, "cancelled"), /^blocked_rescheduled$/);

    // Completion before the start is refused (CompletedOnlyAfterStart), with no write.
    await expectRefused(t, "markComplete before start", async () => (await markComplete(t, moved.newId!), "completed"), /has not started yet/);

    // timePasses, then markComplete.
    w = await step(t, w, "timePasses", () => timePasses(t, moved.newId!));
    expect(w.appts[1].past).toBe(true);
    // A client cannot cancel or reschedule a visit that has started (ClientCancelOnlyBeforeStart).
    await expectRefused(t, "clientCancelByToken after start", () => cancelByToken(t, moved.newHash), /^not_cancelable$/);
    await expectRefused(t, "clientRescheduleByToken after start", async () => (await rescheduleByToken(t, moved.newId!, moved.newHash, t.f.TA)).result, /^appointment_not_reschedulable$/);

    w = await step(t, w, "markComplete", async () => {
      await markComplete(t, moved.newId!);
    });
    expect(w.appts[1].status).toBe("completed");
    await expectRefused(t, "markComplete twice", async () => (await markComplete(t, moved.newId!), "completed"), /not confirmed/);

    // chart (treatment memory): start_session links a session to the completed visit.
    w = await step(t, w, "chart", async () => {
      const r = await startSession(t, moved.newId!);
      expect(r.rows[0].session_id).toBeTruthy();
    });
    expect(w.appts[1].charted).toBe(true);
    // A charted visit's outcome cannot be reverted (the model's revertOutcome guard).
    await expectRefused(t, "revert a charted visit", () => revert(t, moved.newId!, "completed"), /^blocked_linked_session$/);
  });
});

describe("golden appointment writes: cancellations and the governed revert", () => {
  it("a client cancel before the start, then an owner revert, stays inside the model", async () => {
    const t = track(await seedFixture("client-cancel"));
    let w = await project(t);
    let a!: { result: string; id: string | null; hash: string };
    w = await step(t, w, "publicBook A", async () => {
      a = await book(t, t.f.clientId, t.f.TA);
      expect(a.result).toBe("created");
      adopt(t, a.id!, a.hash, t.f.TA);
    });
    w = await step(t, w, "clientCancelByToken", async () => {
      expect(await cancelByToken(t, a.hash)).toBe("cancelled");
    });
    expect(w.appts[0]).toMatchObject({ status: "cancelled", cancelledBy: "client", past: false, tokenLive: false });
    await expectTokenDead(t, a.id!);
    await expectRefused(t, "clientCancelByToken twice", () => cancelByToken(t, a.hash), /^already_cancelled$/);

    // The freed slot can be booked by someone else; reverting the cancel would then double-book, so it is refused.
    let b!: { result: string; id: string | null; hash: string };
    w = await step(t, w, "publicBook A by another client", async () => {
      b = await book(t, t.f.otherClientId, t.f.TA);
      expect(b.result).toBe("created");
      adopt(t, b.id!, b.hash, t.f.TA);
    });
    await expectRefused(t, "revert into a taken slot", () => revert(t, a.id!, "cancelled"), /^slot_conflict$/);

    // Free the slot (staff cancel of the second booking), then the revert goes through: cancelled -> confirmed.
    w = await step(t, w, "staffCancel", async () => {
      expect(await staffCancel(t, b.id!)).toBe("cancelled");
    });
    expect(w.appts[1]).toMatchObject({ status: "cancelled", cancelledBy: "staff" });
    await expectTokenDead(t, b.id!);
    w = await step(t, w, "revertOutcome cancelled->confirmed", async () => {
      expect(await revert(t, a.id!, "cancelled")).toBe("ok");
    });
    expect(w.appts[0]).toMatchObject({ status: "confirmed", cancelledBy: null });
    await expectRefused(t, "revert again", () => revert(t, a.id!, "cancelled"), /^status_mismatch$/);
  });

  it("a staff cancel, a revert and a completed visit's revert stay inside the model", async () => {
    const t = track(await seedFixture("staff-cancel"));
    let w = await project(t);
    let a!: { result: string; id: string | null; hash: string };
    w = await step(t, w, "publicBook B", async () => {
      a = await book(t, t.f.clientId, t.f.TB);
      expect(a.result).toBe("created");
      adopt(t, a.id!, a.hash, t.f.TB);
    });
    w = await step(t, w, "staffCancel", async () => {
      expect(await staffCancel(t, a.id!)).toBe("cancelled");
    });
    await expectTokenDead(t, a.id!);
    w = await step(t, w, "revertOutcome cancelled->confirmed", async () => {
      expect(await revert(t, a.id!, "cancelled")).toBe("ok");
    });
    // The model's revertOutcome keeps tokenLive as it was: once a visit was cancelled, the client's emailed token stays
    // dead even after the owner reopens the visit. Ask the real commands what that token can do now (rolled back).
    expect(await tokenProbe(t, a.id!), "the original token after a staff cancel and an owner revert").toEqual({
      cancel: expect.not.stringMatching(/^cancelled$/),
      reschedule: expect.not.stringMatching(/^success$/),
    });
    w = await step(t, w, "timePasses", () => timePasses(t, a.id!));
    w = await step(t, w, "markComplete", async () => {
      await markComplete(t, a.id!);
    });
    // An uncharted completed visit can be reopened: completed -> confirmed.
    w = await step(t, w, "revertOutcome completed->confirmed", async () => {
      expect(await revert(t, a.id!, "completed")).toBe("ok");
    });
    expect(w.appts[0]).toMatchObject({ status: "confirmed", past: true });
    // Reopened but started: still not the client's to cancel.
    await expectRefused(t, "clientCancelByToken on the reopened past visit", () => cancelByToken(t, a.hash), /^not_cancelable$/);
  });
});
