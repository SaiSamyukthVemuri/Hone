import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import {
  INVITATION_LIFETIME_MS,
  listTeamInvitations,
  planInvitation,
  readOpenInvitation,
  readTeamInvitations,
  writeInvitation,
} from "@/lib/team/invitation-plan";
import type { InvitationRole } from "@/lib/types/database";

// HON-210: team settings' invite runs as the signed-in owner, under RLS, through the real PostgREST. With 0447 an
// expired invitation is replaced and a live one is refreshed in place, never leaving two pending rows for one
// address at one studio. Without 0447 the same code refuses an open invitation and writes nothing.

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const LOCAL_JWT_SECRET = process.env.HONE_LOCAL_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ iss: "supabase-demo", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...claims });
  const sig = createHmac("sha256", LOCAL_JWT_SECRET).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
const asOwner = (userId: string): SupabaseClient =>
  createClient(E2E_SUPABASE_URL, jwt({ role: "anon" }), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt({ role: "authenticated", sub: userId })}` } },
  });

let has0447 = false;
beforeAll(async () => {
  const { rows } = await adminQuery(
    `select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'pending_invitations' and column_name = 'expires_at'`,
  );
  has0447 = rows.length === 1;
});
afterAll(async () => {
  await closePool();
});

const freshEmail = () => `reinv210-${randomUUID().slice(0, 8)}@harness.local`;
type Row = { id: string; status: string; role: string; expires_at?: string; created_at: string };
const rowsFor = async (studioId: string, email: string) =>
  (await adminQuery(`select * from public.pending_invitations where studio_id = $1 and lower(email) = $2 order by created_at`, [studioId, email]))
    .rows as Row[];

async function seedInvite(studioId: string, email: string, expiresIn?: string): Promise<string> {
  const { rows } = await adminQuery(
    expiresIn === undefined
      ? `insert into public.pending_invitations (studio_id, email, role, display_name) values ($1, $2, 'practitioner', 'Invited') returning id`
      : `insert into public.pending_invitations (studio_id, email, role, display_name, expires_at)
         values ($1, $2, 'practitioner', 'Invited', now() + $3::interval) returning id`,
    expiresIn === undefined ? [studioId, email] : [studioId, email, expiresIn],
  );
  return (rows[0] as { id: string }).id;
}

async function readOpenOrThrow(db: SupabaseClient, studioId: string, email: string) {
  const read = await readOpenInvitation(db, studioId, email);
  if (!read.ok) throw new Error("the open-invitation read failed");
  return read.open;
}

async function teamList(s: SeededStudio) {
  const now = new Date();
  const read = await readTeamInvitations(asOwner(s.userId), s.studioId, now);
  if (!read.ok) throw new Error(`the team invitation read failed: ${read.code}`);
  return listTeamInvitations(read.rows, now);
}

async function reinvite(s: SeededStudio, email: string, role: InvitationRole) {
  const db = asOwner(s.userId);
  const now = new Date();
  const read = await readOpenInvitation(db, s.studioId, email);
  if (!read.ok) throw new Error("the open-invitation read failed");
  const plan = planInvitation(read.open, role, now);
  if (plan.kind === "refuse_pending") return { plan, write: null };
  const write = await writeInvitation(db, plan, { studioId: s.studioId, email, invitedBy: s.practitionerId, role, displayName: "Invited" }, now);
  return { plan, write };
}

describe("team settings re-invite as the owner, through PostgREST and RLS", () => {
  it("with 0447: re-inviting an address whose invitation expired (not yet swept) succeeds, with one pending row and a fresh 14-day window", async (t) => {
    t.skip(!has0447, "this stack has no 0447");
    const s = await seedStudio("reinv210a");
    const email = freshEmail();
    const old = await seedInvite(s.studioId, email, "-1 minute");
    const { plan, write } = await reinvite(s, email, "receptionist");
    expect(plan).toEqual({ kind: "replace_expired", id: old });
    expect(write).toEqual({ ok: true });
    const rows = await rowsFor(s.studioId, email);
    expect(rows.map((r) => [r.id === old, r.status, r.role])).toEqual([[true, "expired", "practitioner"], [false, "pending", "receptionist"]]);
    const fresh = Date.parse(rows[1].expires_at!) - Date.parse(rows[1].created_at);
    expect(Math.round(fresh / 86_400_000)).toBe(14);
  });

  it("with 0447: re-inviting a live invitation for the same role refreshes it in place: still one row, expiring 14 days from now", async (t) => {
    t.skip(!has0447, "this stack has no 0447");
    const s = await seedStudio("reinv210b");
    const email = freshEmail();
    const live = await seedInvite(s.studioId, email, "1 day");
    const before = Date.now();
    const { plan, write } = await reinvite(s, email, "practitioner");
    expect(plan).toEqual({ kind: "refresh", id: live, displayName: "Invited" });
    expect(write).toEqual({ ok: true });
    const rows = await rowsFor(s.studioId, email);
    expect(rows.map((r) => [r.id, r.status])).toEqual([[live, "pending"]]);
    const ahead = Date.parse(rows[0].expires_at!) - before;
    expect(Math.abs(ahead - INVITATION_LIFETIME_MS)).toBeLessThan(60_000);
  });

  it("with 0447: a swept (expired) invitation is not open; re-inviting inserts one new pending row", async (t) => {
    t.skip(!has0447, "this stack has no 0447");
    const s = await seedStudio("reinv210c");
    const email = freshEmail();
    const old = await seedInvite(s.studioId, email, "-1 minute");
    await adminQuery(`select public.expire_pending_invitations($1, $2)`, [s.studioId, email]);
    const { plan, write } = await reinvite(s, email, "practitioner");
    expect(plan).toEqual({ kind: "new" });
    expect(write).toEqual({ ok: true });
    expect((await rowsFor(s.studioId, email)).map((r) => [r.id === old, r.status])).toEqual([[true, "expired"], [false, "pending"]]);
  });

  it("with 0447: the team list shows the overdue row as expired and the live one as waiting, read as the owner", async (t) => {
    t.skip(!has0447, "this stack has no 0447");
    const s = await seedStudio("reinv210d");
    const overdue = await seedInvite(s.studioId, freshEmail(), "-1 minute");
    const live = await seedInvite(s.studioId, freshEmail(), "3 days");
    const listed = await teamList(s);
    expect(new Map(listed.map((l) => [l.invitation.id, l.expired]))).toEqual(new Map([[overdue, true], [live, false]]));
  });

  it("with 0447: a swept invitation that was resent for months stays listed as expired for 30 days after it expired", async (t) => {
    t.skip(!has0447, "this stack has no 0447");
    const s = await seedStudio("reinv210hist");
    const insertAged = async (createdAgo: string, expiredAgo: string) =>
      ((await adminQuery(
        `insert into public.pending_invitations (studio_id, email, role, display_name, status, created_at, expires_at)
         values ($1, $2, 'practitioner', 'Invited', 'expired', now() - $3::interval, now() - $4::interval) returning id`,
        [s.studioId, freshEmail(), createdAgo, expiredAgo],
      )).rows[0] as { id: string }).id;
    const recent = await insertAged("120 days", "10 days");
    const old = await insertAged("120 days", "40 days");
    const listed = await teamList(s);
    expect(listed.map((l) => [l.invitation.id, l.expired])).toEqual([[recent, true]]);
    expect(listed.some((l) => l.invitation.id === old)).toBe(false);
  });

  it("a 23505 from a racing invite at this studio is reported as this studio's, before or after 0447", async () => {
    const s = await seedStudio("reinv210race");
    const email = freshEmail();
    const db = asOwner(s.userId);
    const plan = planInvitation((await readOpenOrThrow(db, s.studioId, email)), "practitioner", new Date());
    expect(plan).toEqual({ kind: "new" });
    await seedInvite(s.studioId, email.toUpperCase());
    const write = await writeInvitation(db, plan as { kind: "new" }, { studioId: s.studioId, email, invitedBy: s.practitionerId, role: "practitioner", displayName: "Invited" }, new Date());
    expect(write).toEqual({ ok: false, reason: "duplicate_here" });
  });

  it("an invitation for the same address at another studio: before 0447 it blocks (reported as elsewhere), after 0447 it does not", async () => {
    const mine = await seedStudio("reinv210mine");
    const theirs = await seedStudio("reinv210theirs");
    const email = freshEmail();
    await seedInvite(theirs.studioId, email);
    const { plan, write } = await reinvite(mine, email, "practitioner");
    expect(plan).toEqual({ kind: "new" });
    expect(write).toEqual(has0447 ? { ok: true } : { ok: false, reason: "duplicate_elsewhere" });
  });

  it.each([
    ["star", "a*e", "alice"],
    ["percent", "a%e", "alice"],
    ["underscore", "a_b", "axb"],
    ["backslash", "a\\b", "ab"],
  ])("%s: an address matches only itself; a live invitation for the lookalike is untouched", async (_name, local, lookalikeLocal) => {
    const s = await seedStudio("reinv210like");
    const tag = randomUUID().slice(0, 8);
    const address = `${local}-${tag}@harness.local`;
    const lookalike = `${lookalikeLocal}-${tag}@harness.local`;
    const live = has0447 ? await seedInvite(s.studioId, lookalike, "3 days") : await seedInvite(s.studioId, lookalike);
    const before = await rowsFor(s.studioId, lookalike);
    const { plan, write } = await reinvite(s, address, "practitioner");
    expect(plan).toEqual({ kind: "new" });
    expect(write).toEqual({ ok: true });
    expect(await rowsFor(s.studioId, lookalike)).toEqual(before);
    expect(before.map((r) => r.id)).toEqual([live]);
    expect((await rowsFor(s.studioId, address)).map((r) => r.status)).toEqual(["pending"]);
  });

  it("without 0447: an open invitation is refused and nothing is written; the team list reads and shows it waiting", async (t) => {
    t.skip(has0447, "this stack has 0447");
    const s = await seedStudio("reinv210pre");
    const email = freshEmail();
    const open = await seedInvite(s.studioId, email);
    const before = await rowsFor(s.studioId, email);
    for (const role of ["practitioner", "owner"] as const) {
      const { plan, write } = await reinvite(s, email, role);
      expect(plan).toEqual({ kind: "refuse_pending", role: "practitioner" });
      expect(write).toBeNull();
    }
    expect(await rowsFor(s.studioId, email)).toEqual(before);
    expect((await teamList(s)).map((l) => [l.invitation.id, l.expired])).toEqual([[open, false]]);
  });

  it("without 0447: no open invitation means one insert, as today", async (t) => {
    t.skip(has0447, "this stack has 0447");
    const s = await seedStudio("reinv210pre2");
    const email = freshEmail();
    const { plan, write } = await reinvite(s, email, "practitioner");
    expect(plan).toEqual({ kind: "new" });
    expect(write).toEqual({ ok: true });
    expect((await rowsFor(s.studioId, email)).map((r) => r.status)).toEqual(["pending"]);
  });
});
