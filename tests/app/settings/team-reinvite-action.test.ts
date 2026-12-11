import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-210: once 0447 gives each invitation a 14-day expiry, inviting an address whose invitation at this studio
// has expired succeeds, and inviting one whose invitation is still open refreshes it in place. Before 0447 the
// rows carry no expires_at and the action refuses exactly as it did.

type Call = { table: string; op: string; values?: unknown; filters: Array<[string, unknown]> };
type Row = Record<string, unknown>;
const ctx = vi.hoisted(() => ({
  open: null as Row | null,
  others: [] as Row[],
  afterInsert: null as Row[] | null,
  practitioners: [] as Row[],
  desk: [] as Row[],
  byId: null as Row | null,
  refreshed: [{ id: "x" }] as unknown[],
  calls: [] as Call[],
  sent: [] as string[],
  texts: [] as string[],
  capAllowed: true,
  insertError: null as { code: string; message: string } | null,
}));

// The fake answers every pending read with ALL of the studio's pending rows, like the coarse query the code sends,
// so only the code's own exact address comparison can pick the right one.
function studioPendingRows(): Row[] {
  if (ctx.afterInsert && ctx.calls.some((c) => c.op === "insert")) return ctx.afterInsert;
  return [...ctx.others, ...(ctx.open ? [{ email: EMAIL, ...ctx.open }] : [])];
}

function builder(table: string) {
  const call: Call = { table, op: "select", filters: [] };
  ctx.calls.push(call);
  const b: Record<string, unknown> = {};
  for (const m of ["eq", "ilike", "in"]) {
    b[m] = (col: string, val: unknown) => (call.filters.push([`${m}:${col}`, val]), b);
  }
  b.select = () => b;
  b.update = (values: unknown) => ((call.op = "update"), (call.values = values), b);
  b.insert = async (values: unknown) => ((call.op = "insert"), (call.values = values), { error: ctx.insertError });
  b.maybeSingle = async () => {
    if (table === "pending_invitations" && call.filters.some(([f]) => f === "eq:id")) return { data: ctx.byId, error: null };
    return { data: null, error: null };
  };
  b.then = (resolve: (v: unknown) => void) => {
    if (call.op === "update") {
      return resolve("expires_at" in (call.values as object) ? { data: ctx.refreshed, error: null } : { error: null });
    }
    if (table === "pending_invitations") return resolve({ data: studioPendingRows(), error: null });
    if (table === "practitioners") return resolve({ data: ctx.practitioners, error: null });
    if (table === "studio_receptionists") return resolve({ data: ctx.desk, error: null });
    return resolve({ data: [], error: null });
  };
  return b;
}
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (table: string) => builder(table) }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/rate-limit/public", () => ({
  STUDIO_DAILY_INVITATION_LIMIT: 50,
  limitStudioInvitations: async () => ({ allowed: ctx.capAllowed }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner-practitioner", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Synthetic Studio" },
  }),
}));
vi.mock("@/lib/email/client", () => ({
  getResendTransport: () => ({
    emails: {
      send: async (p: { to: string; text: string }) => (ctx.sent.push(p.to), ctx.texts.push(p.text), { data: { id: "m" }, error: null }),
    },
  }),
  FROM_ADDRESS: "Hone <noreply@example.test>",
}));

const { invitePractitionerAction, resendInvitationAction } = await import("@/app/(app)/settings/team/actions");
const { FRONT_DESK_FULL_MESSAGE, FRONT_DESK_NOT_ENABLED, FRONT_DESK_OFF_MESSAGE, FRONT_DESK_SEAT_LIMIT } = await import(
  "@/lib/team-seats/errors"
);

const EMAIL = "person@example.test";
const future = () => new Date(Date.now() + 5 * 86_400_000).toISOString();
const past = () => new Date(Date.now() - 60_000).toISOString();
function invite(role = "practitioner", email = EMAIL) {
  const f = new FormData();
  f.set("email", email);
  f.set("role", role);
  return invitePractitionerAction(f);
}
const writes = () => ctx.calls.filter((c) => c.op !== "select").map((c) => ({ op: c.op, values: c.values }));

beforeEach(() => {
  ctx.open = null;
  ctx.byId = null;
  ctx.refreshed = [{ id: "x" }];
  ctx.texts = [];
  ctx.capAllowed = true;
  ctx.insertError = null;
  ctx.others = [];
  ctx.afterInsert = null;
  ctx.practitioners = [];
  ctx.desk = [];
  ctx.calls = [];
  ctx.sent = [];
});

describe("before 0447 (no expires_at on the row), the invite action is unchanged", () => {
  it("an open invitation refuses with today's message, for any role, and writes and sends nothing", async () => {
    for (const role of ["practitioner", "owner"]) {
      ctx.calls = [];
      ctx.open = { id: "open-1", role: "practitioner", status: "pending" };
      expect(await invite(role)).toEqual({ ok: false, error: `${EMAIL} already has a pending invite at this studio.` });
      expect(writes()).toEqual([]);
    }
    expect(ctx.sent).toEqual([]);
  });

  it("the open-invitation read selects every column of this studio's pending rows: no expires_at filter, no address pattern", async () => {
    await invite();
    const read = ctx.calls.find((c) => c.table === "pending_invitations" && c.op === "select");
    expect(read?.filters).toEqual([["eq:studio_id", "studio-1"], ["eq:status", "pending"]]);
    expect(ctx.calls.flatMap((c) => c.filters).filter(([f]) => f.startsWith("ilike:"))).toEqual([]);
  });

  it("no open invitation: one insert and one email, as before", async () => {
    expect(await invite()).toEqual({ ok: true, email: EMAIL });
    expect(writes()).toEqual([
      { op: "insert", values: expect.objectContaining({ studio_id: "studio-1", email: EMAIL, status: "pending" }) },
    ]);
    expect(ctx.sent).toEqual([EMAIL]);
  });
});

describe("after 0447", () => {
  it("re-inviting an address whose only invitation has expired succeeds: the old row is marked expired, then a new one is inserted", async () => {
    ctx.open = { id: "old", role: "practitioner", status: "pending", expires_at: past() };
    expect(await invite("receptionist")).toEqual({ ok: true, email: EMAIL });
    expect(writes()).toEqual([
      { op: "update", values: { status: "expired" } },
      { op: "insert", values: expect.objectContaining({ email: EMAIL, role: "receptionist", status: "pending" }) },
    ]);
    const expire = ctx.calls.find((c) => c.op === "update");
    expect(expire?.filters).toEqual([["eq:id", "old"], ["eq:studio_id", "studio-1"], ["eq:status", "pending"]]);
    expect(ctx.sent).toEqual([EMAIL]);
  });

  it("re-inviting a live invitation for the same role refreshes its 14-day window in place and emails again, with no insert", async () => {
    ctx.open = { id: "live", role: "practitioner", status: "pending", expires_at: future() };
    const before = Date.now();
    expect(await invite()).toEqual({ ok: true, email: EMAIL });
    const w = writes();
    expect(w).toHaveLength(1);
    expect(w[0].op).toBe("update");
    const expiresAt = Date.parse((w[0].values as { expires_at: string }).expires_at);
    expect(expiresAt - before).toBeGreaterThanOrEqual(14 * 86_400_000 - 1000);
    expect(expiresAt - before).toBeLessThanOrEqual(14 * 86_400_000 + 5000);
    expect(ctx.sent).toEqual([EMAIL]);
  });

  it("a refresh that matched no row (accepted, revoked or swept meanwhile) sends nothing and asks for a reload", async () => {
    ctx.open = { id: "live", role: "practitioner", status: "pending", expires_at: future() };
    ctx.refreshed = [];
    const r = await invite();
    expect(r.ok).toBe(false);
    expect(ctx.sent).toEqual([]);
  });

  it("a live invitation for another role is refused, naming that role, and nothing is written", async () => {
    ctx.open = { id: "live", role: "practitioner", status: "pending", expires_at: future() };
    expect(await invite("owner")).toEqual({
      ok: false,
      error: `${EMAIL} already has a pending invite at this studio as a practitioner. Revoke it first to invite them with a different role.`,
    });
    expect(writes()).toEqual([]);
  });

  it("the row's Invite again button re-invites with that row's address, role and name", async () => {
    ctx.byId = { id: "swept", email: "Person@Example.test", role: "receptionist", display_name: "Invited teammate", status: "expired", expires_at: past() };
    const f = new FormData();
    f.set("id", "swept");
    expect(await resendInvitationAction(f)).toEqual({ ok: true, email: EMAIL });
    expect(writes()).toEqual([
      { op: "insert", values: expect.objectContaining({ email: EMAIL, role: "receptionist", display_name: "Invited teammate" }) },
    ]);
  });

  it("the button reads the row only within this studio, and refuses one that is not found there", async () => {
    const f = new FormData();
    f.set("id", "gone");
    expect(await resendInvitationAction(f)).toEqual({ ok: false, error: "That invitation is no longer open. Reload the page." });
    const read = ctx.calls.find((c) => c.filters.some(([k]) => k === "eq:id"));
    expect(read?.filters).toEqual([
      ["eq:id", "gone"],
      ["eq:studio_id", "studio-1"],
      ["in:status", ["pending", "expired"]],
    ]);
    expect(writes()).toEqual([]);
  });

  it("refreshing keeps the row's name when the form leaves it blank, in the row and in the email", async () => {
    ctx.open = { id: "live", role: "practitioner", status: "pending", display_name: "Invited teammate", expires_at: future() };
    expect(await invite()).toEqual({ ok: true, email: EMAIL });
    expect(writes()[0].values).toMatchObject({ display_name: "Invited teammate" });
    expect(ctx.texts[0]).toContain("Invited teammate");
  });

  it("refreshing with a name typed in the form updates the row, and the email uses it", async () => {
    ctx.open = { id: "live", role: "practitioner", status: "pending", display_name: "Old name", expires_at: future() };
    const f = new FormData();
    f.set("email", EMAIL);
    f.set("role", "practitioner");
    f.set("display_name", "New name");
    expect(await invitePractitionerAction(f)).toEqual({ ok: true, email: EMAIL });
    expect(writes()[0].values).toMatchObject({ display_name: "New name" });
    expect(ctx.texts[0]).toContain("New name");
    expect(ctx.texts[0]).not.toContain("Old name");
  });

  it("a 23505 whose conflicting row is in this studio asks for a reload, before or after 0447", async () => {
    ctx.insertError = { code: "23505", message: "duplicate key value violates unique constraint" };
    ctx.afterInsert = [{ id: "theirs", email: EMAIL.toUpperCase(), role: "practitioner", status: "pending" }];
    expect(await invite()).toEqual({ ok: false, error: `Someone at this studio just invited ${EMAIL}. Reload the page to see that invitation.` });
    expect(ctx.sent).toEqual([]);
  });

  it("a 23505 with no conflicting row in this studio (before 0447: another studio's invitation) keeps the support message", async () => {
    ctx.insertError = { code: "23505", message: "duplicate key value violates unique constraint" };
    ctx.afterInsert = [{ id: "someone-else", email: "other@example.test", role: "practitioner", status: "pending" }];
    expect(await invite()).toEqual({
      ok: false,
      error: `${EMAIL} can't be invited right now because an earlier invitation to this address is still open. Contact Hone support to clear it, then invite them again.`,
    });
  });
});

// Each pair: the address invited, and a different address that a LIKE pattern built from it would match.
const LOOKALIKES = [
  ["star", "a*e@example.test", "alice@example.test"],
  ["percent", "a%e@example.test", "alice@example.test"],
  ["underscore", "a_b@example.test", "axb@example.test"],
  ["backslash", "a\\b@example.test", "ab@example.test"],
] as const;

describe("an address only ever matches itself (exact, case-insensitive)", () => {
  it.each(LOOKALIKES)("%s: a live invitation for the lookalike is left alone and the address gets its own row", async (_name, address, lookalike) => {
    ctx.others = [{ id: "lookalike-live", email: lookalike, role: "practitioner", status: "pending", expires_at: future() }];
    expect(await invite("practitioner", address)).toEqual({ ok: true, email: address });
    expect(writes()).toEqual([{ op: "insert", values: expect.objectContaining({ email: address }) }]);
    expect(ctx.sent).toEqual([address]);
  });

  it.each(LOOKALIKES)("%s: an active practitioner with the lookalike address does not block the invite", async (_name, address, lookalike) => {
    ctx.practitioners = [{ id: "p", email: lookalike }];
    expect(await invite("practitioner", address)).toEqual({ ok: true, email: address });
  });

  it.each(LOOKALIKES)("%s: an active front desk member with the lookalike address does not block a front desk invite", async (_name, address, lookalike) => {
    ctx.desk = [{ id: "d", email: lookalike }];
    expect(await invite("receptionist", address)).toEqual({ ok: true, email: address });
  });

  it("a front desk member stored in another letter case is already on the front desk", async () => {
    ctx.desk = [{ id: "d", email: EMAIL.toUpperCase() }];
    expect(await invite("receptionist")).toEqual({ ok: false, error: `${EMAIL} is already on this studio's front desk.` });
    expect(writes()).toEqual([]);
  });

  it("the same address in another letter case is still the same address", async () => {
    ctx.others = [{ id: "mine", email: EMAIL.toUpperCase(), role: "practitioner", status: "pending", expires_at: future() }];
    ctx.practitioners = [];
    expect(await invite()).toEqual({ ok: true, email: EMAIL });
    expect(writes().map((w) => w.op)).toEqual(["update"]);
    ctx.calls = [];
    ctx.practitioners = [{ id: "p", email: ` ${EMAIL.toUpperCase()} ` }];
    expect((await invite()).ok).toBe(false);
  });
});

describe("refusals before any write", () => {
  it("when the daily cap refuses, nothing is written and nothing is sent, on every path", async () => {
    ctx.capAllowed = false;
    for (const open of [null, { id: "old", role: "practitioner", expires_at: past() }, { id: "live", role: "practitioner", expires_at: future() }]) {
      ctx.calls = [];
      ctx.open = open;
      const r = await invite();
      expect(r).toEqual({ ok: false, error: "Your studio has sent 50 invitations today. You can send more tomorrow." });
      expect(writes()).toEqual([]);
    }
    expect(ctx.sent).toEqual([]);
  });

  it.each([
    [FRONT_DESK_SEAT_LIMIT, FRONT_DESK_FULL_MESSAGE],
    [FRONT_DESK_NOT_ENABLED, FRONT_DESK_OFF_MESSAGE],
  ])("an insert refused with %s shows the fixed front desk message and sends nothing", async (code, message) => {
    ctx.insertError = { code: "P0001", message: code };
    expect(await invite("receptionist")).toEqual({ ok: false, error: message });
    expect(ctx.sent).toEqual([]);
  });
});
