import { beforeEach, describe, expect, it, vi } from "vitest";

// F26-01: an invitation past its expires_at (0447) stayed 'pending', because nothing calls the 0447 sweeper, so the
// owner's plain re-invite was refused as "already has a pending invite" and the per-studio unique index would also
// have refused the insert. The invite action now closes that one expired row as 'expired' (a final status, 0441/0447)
// through the owner's own session, scoped to the owner's studio, before it inserts the new invitation.

const INVITEE = "teammate.synthetic@example.test";
type Row = { id: string; studio_id: string; email: string; status: string; expires_at?: string | null };
type Filter = { op: string; col: string; val: unknown };

const db = vi.hoisted(() => ({
  rows: [] as Row[],
  updates: [] as Array<{ payload: Record<string, unknown>; filters: Filter[] }>,
  inserted: [] as Row[],
}));

function matches(row: Row, filters: Filter[]): boolean {
  return filters.every(({ op, col, val }) => {
    const v = (row as Record<string, unknown>)[col];
    if (op === "eq") return v === val;
    if (op === "ilike") return typeof v === "string" && v.toLowerCase() === String(val).toLowerCase();
    if (op === "lte") return typeof v === "string" && Date.parse(v) <= Date.parse(String(val));
    throw new Error(`unmodelled filter ${op}`);
  });
}

function table(name: string) {
  const filters: Filter[] = [];
  let update: Record<string, unknown> | null = null;
  const b: Record<string, unknown> = {};
  for (const op of ["eq", "ilike", "lte"]) {
    b[op] = (col: string, val: unknown) => (filters.push({ op, col, val }), b);
  }
  b.select = () => b;
  b.maybeSingle = async () => {
    if (name !== "pending_invitations") return { data: null, error: null };
    const hits = db.rows.filter((r) => matches(r, filters));
    if (hits.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows" } };
    return { data: hits[0] ?? null, error: null };
  };
  b.update = (payload: Record<string, unknown>) => ((update = payload), b);
  b.insert = async (row: Row) => {
    const clash = db.rows.some(
      (r) => r.status === "pending" && r.studio_id === row.studio_id && r.email.toLowerCase() === row.email.toLowerCase(),
    );
    if (clash) return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
    const created = { ...row, id: `inv-${db.rows.length + 1}` };
    db.rows.push(created);
    db.inserted.push(created);
    return { error: null };
  };
  b.then = (resolve: (v: unknown) => void) => {
    if (update) {
      db.updates.push({ payload: update, filters: [...filters] });
      for (const r of db.rows) if (matches(r, filters)) Object.assign(r, update);
    }
    resolve({ error: null });
  };
  return b;
}

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => null, FROM_ADDRESS: "Hone <noreply@example.test>" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (name: string) => table(name) }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner-practitioner", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Synthetic Studio" },
  }),
}));

const { invitePractitionerAction } = await import("@/app/(app)/settings/team/actions");

const PAST = new Date(Date.now() - 86_400_000).toISOString();
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();

function invite() {
  const f = new FormData();
  f.set("email", INVITEE);
  f.set("role", "practitioner");
  return invitePractitionerAction(f);
}

beforeEach(() => {
  db.rows = [];
  db.updates = [];
  db.inserted = [];
});

describe("re-inviting an address whose invitation has expired", () => {
  it("closes the expired invitation as expired and sends a new one", async () => {
    db.rows.push({ id: "inv-old", studio_id: "studio-1", email: INVITEE, status: "pending", expires_at: PAST });
    expect(await invite()).toEqual({ ok: true, email: INVITEE });
    expect(db.rows.find((r) => r.id === "inv-old")?.status).toBe("expired");
    expect(db.inserted).toHaveLength(1);
    expect(db.inserted[0]).toMatchObject({ studio_id: "studio-1", email: INVITEE, status: "pending" });
  });

  it("closes only that row, only in the owner's studio, only while still pending and expired", async () => {
    db.rows.push({ id: "inv-old", studio_id: "studio-1", email: INVITEE, status: "pending", expires_at: PAST });
    await invite();
    expect(db.updates).toHaveLength(1);
    const { payload, filters } = db.updates[0];
    expect(payload).toEqual({ status: "expired" });
    expect(filters).toEqual(
      expect.arrayContaining([
        { op: "eq", col: "id", val: "inv-old" },
        { op: "eq", col: "studio_id", val: "studio-1" },
        { op: "eq", col: "status", val: "pending" },
        expect.objectContaining({ op: "lte", col: "expires_at" }),
      ]),
    );
  });

  it("leaves another studio's expired invitation alone", async () => {
    db.rows.push({ id: "inv-other", studio_id: "studio-2", email: INVITEE, status: "pending", expires_at: PAST });
    expect((await invite()).ok).toBe(true);
    expect(db.rows.find((r) => r.id === "inv-other")?.status).toBe("pending");
    expect(db.updates).toHaveLength(0);
  });
});

describe("an invitation that is still open", () => {
  it("still refuses a second invite while the first has not expired", async () => {
    db.rows.push({ id: "inv-live", studio_id: "studio-1", email: INVITEE, status: "pending", expires_at: FUTURE });
    const r = await invite();
    expect(r).toEqual({ ok: false, error: `${INVITEE} already has a pending invite at this studio.` });
    expect(db.updates).toHaveLength(0);
    expect(db.inserted).toHaveLength(0);
  });

  it("treats a row with no expiry as open", async () => {
    db.rows.push({ id: "inv-legacy", studio_id: "studio-1", email: INVITEE, status: "pending", expires_at: null });
    expect((await invite()).ok).toBe(false);
    expect(db.updates).toHaveLength(0);
  });
});
