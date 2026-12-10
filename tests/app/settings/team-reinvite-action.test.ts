import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-210: once 0447 gives each invitation a 14-day expiry, inviting an address whose invitation at this studio
// has expired succeeds, and inviting one whose invitation is still open refreshes it in place. Before 0447 the
// rows carry no expires_at and the action refuses exactly as it did.

type Call = { op: string; values?: unknown; filters: Array<[string, unknown]> };
const ctx = vi.hoisted(() => ({
  open: null as Record<string, unknown> | null,
  byId: null as Record<string, unknown> | null,
  refreshed: [{ id: "x" }] as unknown[],
  calls: [] as Call[],
  sent: [] as string[],
}));

function builder(table: string) {
  const call: Call = { op: "select", filters: [] };
  ctx.calls.push(call);
  const b: Record<string, unknown> = {};
  for (const m of ["eq", "ilike", "in"]) {
    b[m] = (col: string, val: unknown) => (call.filters.push([`${m}:${col}`, val]), b);
  }
  b.select = () => b;
  b.update = (values: unknown) => ((call.op = "update"), (call.values = values), b);
  b.insert = async (values: unknown) => ((call.op = "insert"), (call.values = values), { error: null });
  b.maybeSingle = async () => {
    if (table !== "pending_invitations") return { data: null, error: null };
    return { data: call.filters.some(([f]) => f === "eq:id") ? ctx.byId : ctx.open, error: null };
  };
  b.then = (resolve: (v: unknown) => void) =>
    resolve(call.op === "update" && "expires_at" in (call.values as object) ? { data: ctx.refreshed, error: null } : { error: null });
  return b;
}
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (table: string) => builder(table) }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/rate-limit/public", () => ({
  STUDIO_DAILY_INVITATION_LIMIT: 50,
  limitStudioInvitations: async () => ({ allowed: true }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner-practitioner", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Synthetic Studio" },
  }),
}));
vi.mock("@/lib/email/client", () => ({
  getResendTransport: () => ({
    emails: { send: async (p: { to: string }) => (ctx.sent.push(p.to), { data: { id: "m" }, error: null }) },
  }),
  FROM_ADDRESS: "Hone <noreply@example.test>",
}));

const { invitePractitionerAction, resendInvitationAction } = await import("@/app/(app)/settings/team/actions");

const EMAIL = "person@example.test";
const future = () => new Date(Date.now() + 5 * 86_400_000).toISOString();
const past = () => new Date(Date.now() - 60_000).toISOString();
function invite(role = "practitioner") {
  const f = new FormData();
  f.set("email", EMAIL);
  f.set("role", role);
  return invitePractitionerAction(f);
}
const writes = () => ctx.calls.filter((c) => c.op !== "select").map((c) => ({ op: c.op, values: c.values }));

beforeEach(() => {
  ctx.open = null;
  ctx.byId = null;
  ctx.refreshed = [{ id: "x" }];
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

  it("the open-invitation read selects every column, so it never names expires_at before the column exists", async () => {
    await invite();
    const read = ctx.calls.find((c) => c.filters.some(([f, v]) => f === "eq:status" && v === "pending"));
    expect(read?.filters).toEqual([["eq:studio_id", "studio-1"], ["ilike:email", EMAIL], ["eq:status", "pending"]]);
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

  it("the button refuses an invitation that is not this studio's or is no longer open", async () => {
    const f = new FormData();
    f.set("id", "gone");
    expect(await resendInvitationAction(f)).toEqual({ ok: false, error: "That invitation is no longer open. Reload the page." });
    expect(writes()).toEqual([]);
  });
});
