// GOLDEN DB-WRITE PROOF: auth (invited, signs in, accepts, lands in their studio). scripts/golden-paths.mjs `dbWrites`.
//
// The spec is tests/golden/models/auth.model.ts. Each test drives the real commands (reconcile_my_pending_invitation as
// the signed-in invitee, admin_accept_pending_invitation through the service path, and the team actions' own SQL for
// invite and revoke) on two seeded studios, reads pending_invitations, practitioners and studio_receptionists back
// after every step, projects them into the model's World and asserts every invariant, that each status change is a
// model edge, and that a refused command writes nothing.
//
// PROJECTION:
//   studios ......... the model's studios 0 and 1 are this test's two seeded studios. Every invitation for the two
//                     addresses, and every membership row of the invitee, must sit in one of them (asserted).
//   emails .......... "a" is the invitee's verified Auth email; "b" is a second address no one here signs in with.
//   final ........... HISTORY: the first non-pending status this test observed for the invitation (carried forward).
//   acceptedEmail ... HISTORY, no column: an invitation that became 'accepted' during a step is credited to the address
//                     of the Auth user who made that step's call. Every acceptance call here is made AS the invitee, so
//                     an invitation to "b" turning accepted would project acceptedEmail "a" and fail AcceptedMatchesEmail.
//   activeAtAccept .. HISTORY: the invitee's active memberships (practitioner + receptionist) in that studio, read
//                     immediately after the step that accepted it.
//   consent ......... "current" when terms and privacy are both accepted at current_terms_version() /
//                     current_privacy_version(); "none" when nothing is stamped; "stale" otherwise.
//   other ........... the studio in which ANOTHER Auth user holds an active practitioner row stored under address "a".
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { check } from "../golden/machine";
import { STATUSES, authModel as model, statusesOf, type Invite, type Row, type World } from "../golden/models/auth.model";

afterAll(async () => {
  await closePool();
});

const ALLOWED_EDGES = check(model, { statusOf: statusesOf }).edges;
const STALE_VERSION = "2025-01-01";

type Ctx = {
  studios: [SeededStudio, SeededStudio];
  me: { id: string; email: string };
  b: string;
  inviteIds: string[];
  /** history carried forward from earlier snapshots */
  history: Map<string, Pick<Invite, "final" | "acceptedEmail" | "activeAtAccept">>;
};

async function authUser(label: string): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `golden-${label}-${id.slice(0, 8)}@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
  return { id, email };
}

async function setup(label: string): Promise<Ctx> {
  const studios: [SeededStudio, SeededStudio] = [await seedStudio(`golden-auth-${label}-0`), await seedStudio(`golden-auth-${label}-1`)];
  const me = await authUser(`${label}-a`);
  return { studios, me, b: `golden-${label}-b-${randomUUID().slice(0, 8)}@harness.local`, inviteIds: [], history: new Map() };
}

const studioIndex = (c: Ctx, id: string) => {
  const i = c.studios.findIndex((s) => s.studioId === id);
  expect(i, `studio ${id} is one of the model's two studios`).toBeGreaterThanOrEqual(0);
  return i as 0 | 1;
};

const CONSENT_SQL = `case
  when terms_accepted_at is not null and privacy_accepted_at is not null
   and terms_version = public.current_terms_version() and privacy_version = public.current_privacy_version() then 'current'
  when terms_accepted_at is null and privacy_accepted_at is null and terms_version is null and privacy_version is null then 'none'
  else 'stale' end`;

async function activeCount(c: Ctx, studio: 0 | 1): Promise<number> {
  const r = await adminQuery(
    `select (select count(*) from public.practitioners where studio_id = $1 and user_id = $2 and active)::int
          + (select count(*) from public.studio_receptionists where studio_id = $1 and user_id = $2 and active)::int as n`,
    [c.studios[studio].studioId, c.me.id],
  );
  return r.rows[0].n as number;
}

async function project(c: Ctx): Promise<World> {
  // Domain: every invitation for either address is tracked, and the invitee has no membership outside the two studios.
  const inv = await adminQuery(`select id from public.pending_invitations where lower(email) in (lower($1), lower($2))`, [c.me.email, c.b]);
  expect(inv.rows.map((r) => r.id as string).sort(), "every invitation for a and b is tracked").toEqual([...c.inviteIds].sort());
  const ids = c.studios.map((s) => s.studioId);
  const outside = await adminQuery(
    `select (select count(*) from public.practitioners where user_id = $1 and not (studio_id = any($2::uuid[])))::int
          + (select count(*) from public.studio_receptionists where user_id = $1 and not (studio_id = any($2::uuid[])))::int as n`,
    [c.me.id, ids],
  );
  expect(outside.rows[0].n, "the invitee has no membership outside the model's studios").toBe(0);

  const rows = await adminQuery(
    `select id, studio_id, email, role, status from public.pending_invitations where id = any($1::uuid[])`,
    [c.inviteIds],
  );
  const byId = new Map(rows.rows.map((r) => [r.id as string, r]));
  const invites: Invite[] = c.inviteIds.map((id) => {
    const r = byId.get(id)!;
    expect(STATUSES as readonly string[]).toContain(r.status);
    const lower = String(r.email).toLowerCase();
    expect([c.me.email.toLowerCase(), c.b.toLowerCase()], `invitation ${id} names a or b`).toContain(lower);
    expect(["practitioner", "receptionist"], `invitation ${id} role`).toContain(r.role);
    const h = c.history.get(id) ?? { final: null, acceptedEmail: null, activeAtAccept: null };
    return {
      studio: studioIndex(c, r.studio_id),
      email: lower === c.me.email.toLowerCase() ? "a" : "b",
      role: r.role,
      status: r.status,
      ...h,
    } as Invite;
  });

  const mem = await adminQuery(
    `select studio_id, 'practitioner' as kind, active, ${CONSENT_SQL} as consent from public.practitioners where user_id = $1
     union all
     select studio_id, 'receptionist', active, ${CONSENT_SQL} from public.studio_receptionists where user_id = $1
     order by 2, 1`,
    [c.me.id],
  );
  const memberships: Row[] = mem.rows.map((r) => ({ studio: studioIndex(c, r.studio_id), kind: r.kind, active: r.active, consent: r.consent }));

  const other = await adminQuery(
    `select studio_id from public.practitioners where active and user_id is distinct from $1 and lower(email) = lower($2) and studio_id = any($3::uuid[])`,
    [c.me.id, c.me.email, ids],
  );
  expect(other.rows.length, "at most one 'other' holder, as the model has").toBeLessThanOrEqual(1);
  return { invites, rows: memberships, other: other.rows.length ? studioIndex(c, other.rows[0].studio_id) : null };
}

function expectInModel(before: World, after: World, name: string) {
  for (const inv of model.invariants) expect(inv.holds(after), `${name}: invariant ${inv.name}\n${JSON.stringify(after)}`).toBe(true);
  const b = statusesOf(before);
  const a = statusesOf(after);
  b.forEach((s, i) => {
    if (s !== a[i]) expect(ALLOWED_EDGES.has(`${s}->${a[i]}`), `${name}: edge ${s}->${a[i]} is in the model`).toBe(true);
  });
}

/** Run one write, carry the history fields forward, and check the projected world. */
async function step(c: Ctx, before: World, name: string, run: () => Promise<void>): Promise<World> {
  await run();
  const raw = await project(c);
  for (const [i, inv] of raw.invites.entries()) {
    const id = c.inviteIds[i];
    const prev = before.invites[i]?.status ?? "pending";
    if (inv.status !== "pending" && !c.history.get(id)?.final) {
      c.history.set(id, {
        final: inv.status as Exclude<Invite["status"], "pending">,
        acceptedEmail: inv.status === "accepted" && prev === "pending" ? "a" : null,
        activeAtAccept: inv.status === "accepted" && prev === "pending" ? await activeCount(c, inv.studio) : null,
      });
    }
  }
  const after = await project(c);
  expectInModel(before, after, name);
  return after;
}

async function snapshot(c: Ctx): Promise<string> {
  const r = await adminQuery(
    `select (select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]') from public.pending_invitations i where lower(i.email) in (lower($2), lower($3))) as inv,
            (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.practitioners p where p.user_id = $1) as prac,
            (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]') from public.studio_receptionists r where r.user_id = $1) as desk`,
    [c.me.id, c.me.email, c.b],
  );
  return JSON.stringify(r.rows[0]);
}

async function expectRefused(c: Ctx, name: string, run: () => Promise<string>, refused: RegExp) {
  const before = await snapshot(c);
  let outcome: string;
  try {
    outcome = await run();
  } catch (e) {
    outcome = `raised: ${(e as Error).message}`;
  }
  expect(outcome, `${name} is refused`).toMatch(refused);
  expect(await snapshot(c), `${name} wrote nothing`).toBe(before);
}

// The real commands.
const reconcile = async (c: Ctx) => ((await userQuery(c.me.id, `select public.reconcile_my_pending_invitation() as r`)).rows[0].r as { status: string }).status;
const adminAccept = async (c: Ctx) => ((await adminQuery(`select public.admin_accept_pending_invitation($1) as r`, [c.me.id])).rows[0].r as { status: string }).status;

/** The DB half of invitePractitionerAction (the action's own pre-checks are the model's `invite` guard). */
async function invite(c: Ctx, studio: 0 | 1, who: "a" | "b", role: "practitioner" | "receptionist"): Promise<string> {
  const s = c.studios[studio];
  const r = await adminQuery(
    `insert into public.pending_invitations (studio_id, email, invited_by, role, display_name, status)
     values ($1, $2, $3, $4, 'Invited Person', 'pending') returning id`,
    [s.studioId, who === "a" ? c.me.email : c.b, s.practitionerId, role],
  );
  const id = r.rows[0].id as string;
  c.inviteIds.push(id);
  return id;
}

/** revokeInvitationAction's update: status = 'revoked' filtered on status = 'pending'. Returns rows changed. */
const revoke = async (c: Ctx, id: string, studio: 0 | 1) =>
  (await adminQuery(`update public.pending_invitations set status = 'revoked' where id = $1 and studio_id = $2 and status = 'pending'`, [id, c.studios[studio].studioId])).rowCount ?? 0;

async function seedPractitionerRow(c: Ctx, studio: 0 | 1, userId: string, email: string, opts: { active: boolean; version: string | null }) {
  await adminQuery(
    `insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, 'Seeded', $3, 'practitioner', $4, $5, $6, $5, $6)`,
    [c.studios[studio].studioId, userId, email, opts.active, opts.version ? new Date().toISOString() : null, opts.version],
  );
}

// =====================================================================================================================

describe("golden auth writes: invite, sign in, accept", () => {
  it("first acceptance, revoke, and a sign-in that links a second studio stay inside the model", async () => {
    const c = await setup("main");
    let w = await project(c);

    let first = "";
    w = await step(c, w, "invite a to studio 0", async () => {
      first = await invite(c, 0, "a", "practitioner");
    });
    // No reusable evidence yet: sign-in reconciliation asks for explicit acceptance and links nothing.
    await expectRefused(c, "reconcile without evidence", () => reconcile(c), /^acceptance_required$/);
    w = await step(c, w, "adminAccept:linked", async () => {
      expect(await adminAccept(c)).toBe("linked");
    });
    expect(w.invites[0]).toMatchObject({ status: "accepted", activeAtAccept: 1 });
    expect(w.rows).toEqual([{ studio: 0, kind: "practitioner", active: true, consent: "current" }]);

    // An accepted invitation cannot be revoked (the action filters on pending), and a second accept finds nothing.
    await expectRefused(c, "revoke an accepted invitation", async () => String(await revoke(c, first, 0)), /^0$/);
    await expectRefused(c, "adminAccept with nothing pending", () => adminAccept(c), /^no_invitation$/);

    // An invitation to another address is revoked: pending -> revoked, and the invitee's sign-in ignores it.
    let toB = "";
    w = await step(c, w, "invite b to studio 1", async () => {
      toB = await invite(c, 1, "b", "practitioner");
    });
    // AtMostOnePendingPerEmail: a second pending invitation for the same address, in ANY studio, is refused.
    await expectRefused(c, "second pending invitation for b", async () => {
      await adminQuery(`insert into public.pending_invitations (studio_id, email, role, display_name, status) values ($1, $2, 'practitioner', 'Dup', 'pending')`, [c.studios[0].studioId, c.b.toUpperCase()]);
      return "inserted";
    }, /pending_invitations_email_pending_unique|duplicate key/);
    await expectRefused(c, "reconcile for a with only b's invitation pending", () => reconcile(c), /^no_invitation$/);
    w = await step(c, w, "revoke b", async () => {
      expect(await revoke(c, toB, 1)).toBe(1);
    });
    expect(w.invites[1]).toMatchObject({ status: "revoked", final: "revoked" });

    // With current evidence on file, a sign-in links the next studio by copying it.
    w = await step(c, w, "invite a to studio 1", async () => {
      await invite(c, 1, "a", "practitioner");
    });
    w = await step(c, w, "reconcile:linked", async () => {
      expect(await reconcile(c)).toBe("linked");
    });
    expect(w.invites[2]).toMatchObject({ status: "accepted", acceptedEmail: "a", activeAtAccept: 1 });
    await expectRefused(c, "reconcile again", () => reconcile(c), /^no_invitation$/);
  });

  it("a receptionist acceptance, the kind guard, and already_linked stay inside the model", async () => {
    const c = await setup("desk");
    let w = await project(c);
    w = await step(c, w, "invite a as receptionist to studio 0", async () => {
      await invite(c, 0, "a", "receptionist");
    });
    w = await step(c, w, "adminAccept:linked receptionist", async () => {
      expect(await adminAccept(c)).toBe("linked");
    });
    expect(w.rows).toEqual([{ studio: 0, kind: "receptionist", active: true, consent: "current" }]);

    // A practitioner invitation into the studio where the invitee is an active receptionist: the 0216 kind guard
    // raises, the whole command rolls back, and the invitation stays pending.
    let clash = "";
    w = await step(c, w, "invite a as practitioner to studio 0", async () => {
      clash = await invite(c, 0, "a", "practitioner");
    });
    await expectRefused(c, "adminAccept into a studio with an active receptionist row", () => adminAccept(c), /^raised: /);
    await expectRefused(c, "reconcile into a studio with an active receptionist row", () => reconcile(c), /^(acceptance_required|raised: .*)$/);
    w = await step(c, w, "revoke the clashing invitation", async () => {
      expect(await revoke(c, clash, 0)).toBe(1);
    });

    // An active practitioner in studio 1 (stored under an address since changed) invited as receptionist there:
    // already_linked accepts the invitation and touches no membership row.
    await seedPractitionerRow(c, 1, c.me.id, `moved-${c.me.email}`, { active: true, version: await currentVersion() });
    w = await project(c);
    w = await step(c, w, "invite a as receptionist to studio 1", async () => {
      await invite(c, 1, "a", "receptionist");
    });
    const rowsBefore = await snapshotRows(c);
    w = await step(c, w, "reconcile:already_linked", async () => {
      expect(await reconcile(c)).toBe("already_linked");
    });
    expect(await snapshotRows(c), "already_linked changes no membership row").toBe(rowsBefore);
    expect(w.invites[2]).toMatchObject({ status: "accepted", activeAtAccept: 1 });
  });

  it("a conflict and an in-place reactivation stay inside the model", async () => {
    const c = await setup("conflict");
    let w = await project(c);
    // "other" holds an active practitioner row in studio 0 under address a.
    const other = await authUser("conflict-other");
    await seedPractitionerRow(c, 0, other.id, c.me.email, { active: true, version: await currentVersion() });
    // The invitee has an INACTIVE practitioner row with stale consent in studio 1.
    await seedPractitionerRow(c, 1, c.me.id, c.me.email, { active: false, version: STALE_VERSION });
    w = await project(c);
    expect(w.other).toBe(0);

    let toZero = "";
    w = await step(c, w, "invite a to studio 0", async () => {
      toZero = await invite(c, 0, "a", "practitioner");
    });
    await expectRefused(c, "reconcile into another user's address", () => reconcile(c), /^conflict$/);
    await expectRefused(c, "adminAccept into another user's address", () => adminAccept(c), /^conflict$/);
    w = await step(c, w, "revoke", async () => {
      expect(await revoke(c, toZero, 0)).toBe(1);
    });

    // Re-invited to the studio where the invitee was deactivated: sign-in cannot link (the row exists, inactive);
    // explicit acceptance reactivates THE SAME row with fresh consent.
    w = await step(c, w, "invite a to studio 1", async () => {
      await invite(c, 1, "a", "practitioner");
    });
    await expectRefused(c, "reconcile with an inactive row", () => reconcile(c), /^acceptance_required$/);
    const rowId = (await adminQuery(`select id from public.practitioners where studio_id = $1 and user_id = $2`, [c.studios[1].studioId, c.me.id])).rows[0].id;
    w = await step(c, w, "adminAccept:linked in place", async () => {
      expect(await adminAccept(c)).toBe("linked");
    });
    expect(w.rows).toEqual([{ studio: 1, kind: "practitioner", active: true, consent: "current" }]);
    expect((await adminQuery(`select id from public.practitioners where studio_id = $1 and user_id = $2`, [c.studios[1].studioId, c.me.id])).rows.map((r) => r.id)).toEqual([rowId]);
  });
});

async function currentVersion(): Promise<string> {
  const r = await adminQuery(`select public.current_terms_version() as t, public.current_privacy_version() as p`);
  expect(r.rows[0].t, "the fixture stamps one version for both policies").toBe(r.rows[0].p);
  return r.rows[0].t as string;
}

async function snapshotRows(c: Ctx): Promise<string> {
  const r = await adminQuery(
    `select (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.practitioners p where p.user_id = $1) as prac,
            (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]') from public.studio_receptionists r where r.user_id = $1) as desk`,
    [c.me.id],
  );
  return JSON.stringify(r.rows[0]);
}
