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
  texts: [] as string[],
  capAllowed: true,
  insertError: null as { code: string; message: string } | null,
}));

function likeMatches(pattern: string, value: string): boolean {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "%") re += ".*";
    else if (c === "_") re += ".";
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i").test(value);
}

function builder(table: string) {
  const call: Call = { op: "select", filters: [] };
  ctx.calls.push(call);
  const b: Record<string, unknown> = {};
  for (const m of ["eq", "ilike", "in"]) {
    b[m] = (col: string, val: unknown) => (call.filters.push([`${m}:${col}`, val]), b);
  }
  b.select = () => b;
  b.update = (values: unknown) => ((call.op = "update"), (call.values = values), b);
  b.insert = async (values: unknown) => ((call.op = "insert"), (call.values = values), { error: ctx.insertError });
  b.maybeSingle = async () => {
    if (table !== "pending_invitations") return { data: null, error: null };
    if (call.filters.some(([f]) => f === "eq:id")) return { data: ctx.byId, error: null };
    const pattern = call.filters.find(([f]) => f === "ilike:email")?.[1] as string;
    const open = ctx.open && likeMatches(pattern, String(ctx.open.email ?? EMAIL)) ? ctx.open : null;
    return { data: open, error: null };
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

  it("a concurrent invite at this studio (23505 on the per-studio index) asks for a reload, not support", async () => {
    ctx.insertError = { code: "23505", message: 'duplicate key value violates unique constraint "pending_invitations_studio_email_pending_unique"' };
    expect(await invite()).toEqual({ ok: false, error: `Someone at this studio just invited ${EMAIL}. Reload the page to see that invitation.` });
    expect(ctx.sent).toEqual([]);
  });

  it("before 0447 a 23505 on the per-email index keeps today's support message", async () => {
    ctx.insertError = { code: "23505", message: 'duplicate key value violates unique constraint "pending_invitations_email_pending_unique"' };
    expect(await invite()).toEqual({
      ok: false,
      error: `${EMAIL} can't be invited right now because an earlier invitation to this address is still open. Contact Hone support to clear it, then invite them again.`,
    });
  });
});

describe("an address with LIKE wildcards only matches itself", () => {
  it("inviting a_b while axb has a live invitation inserts for a_b and leaves axb alone", async () => {
    ctx.open = { id: "axb-live", email: "axb@example.test", role: "practitioner", status: "pending", expires_at: future() };
    expect(await invite("practitioner", "a_b@example.test")).toEqual({ ok: true, email: "a_b@example.test" });
    expect(writes()).toEqual([{ op: "insert", values: expect.objectContaining({ email: "a_b@example.test" }) }]);
    expect(ctx.sent).toEqual(["a_b@example.test"]);
  });

  it("a % in the address is literal too", async () => {
    ctx.open = { id: "other", email: "a-anything-b@example.test", role: "practitioner", status: "pending", expires_at: future() };
    expect(await invite("practitioner", "a%b@example.test")).toEqual({ ok: true, email: "a%b@example.test" });
    expect(writes().map((w) => w.op)).toEqual(["insert"]);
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
