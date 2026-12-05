import { beforeEach, describe, expect, it, vi } from "vitest";

// STUDIO-READY-02b (#824): the owner invites a receptionist through the
// existing invite action. The studio and inviter come from the server; the
// browser chooses only email, name and one of three roles.

const ctx = vi.hoisted(() => ({
  role: "owner" as "owner" | "practitioner",
  rows: {} as Record<string, unknown[]>,
  inserted: [] as Array<{ table: string; row: Record<string, unknown> }>,
  insertError: null as { code: string; message: string } | null,
  sent: 0,
}));

function builder(table: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "ilike"]) b[m] = () => b;
  b.maybeSingle = async () => ({ data: (ctx.rows[table] ?? [])[0] ?? null, error: null });
  b.insert = async (row: Record<string, unknown>) => {
    if (ctx.insertError) return { error: ctx.insertError };
    ctx.inserted.push({ table, row });
    return { error: null };
  };
  return b;
}

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (t: string) => builder(t) }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/subscriptions/owner-team-seats", () => ({ getOwnerTeamSeats: async () => null }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner-practitioner", role: ctx.role, display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Synthetic Studio" },
  }),
}));
vi.mock("@/lib/email/client", () => ({
  getResendTransport: () => ({ emails: { send: async () => ((ctx.sent += 1), { data: { id: "m" }, error: null }) } }),
  FROM_ADDRESS: "Hone <noreply@example.test>",
}));

const { invitePractitionerAction } = await import("@/app/(app)/settings/team/actions");

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  ctx.role = "owner";
  ctx.rows = {};
  ctx.inserted = [];
  ctx.insertError = null;
  ctx.sent = 0;
});

describe("inviting a receptionist", () => {
  it("records a receptionist invitation for the SERVER-resolved studio and inviter", async () => {
    const r = await invitePractitionerAction(
      form({ email: "Desk@Example.test", role: "receptionist", display_name: "Front Desk", studio_id: "forged" }),
    );
    expect(r).toEqual({ ok: true, email: "desk@example.test" });
    expect(ctx.inserted).toEqual([
      {
        table: "pending_invitations",
        row: {
          studio_id: "studio-1",
          email: "desk@example.test",
          invited_by: "owner-practitioner",
          role: "receptionist",
          display_name: "Front Desk",
          status: "pending",
        },
      },
    ]);
  });

  it("refuses an email already on this studio's front desk", async () => {
    ctx.rows = { studio_receptionists: [{ id: "existing" }] };
    const r = await invitePractitionerAction(form({ email: "desk@example.test", role: "receptionist" }));
    expect(r).toEqual({ ok: false, error: "This receptionist is already active at your studio." });
    expect(ctx.inserted).toEqual([]);
  });

  it("rejects an unknown role from the browser without writing or sending an invitation", async () => {
    const r = await invitePractitionerAction(form({ email: "someone@example.test", role: "platform_admin" }));
    expect(r).toEqual({ ok: false, error: "Choose a valid team role." });
    expect(ctx.inserted).toEqual([]);
    expect(ctx.sent).toBe(0);
  });

  it("a non-owner cannot invite anyone, and nothing is written", async () => {
    ctx.role = "practitioner";
    const r = await invitePractitionerAction(form({ email: "desk@example.test", role: "receptionist" }));
    expect(r.ok).toBe(false);
    expect(ctx.inserted).toEqual([]);
  });
});

// HON-44: the database refuses a receptionist invitation while Front Desk is off for the studio or every seat is used (the
// pending_invitations front-desk guard raises P0001). The owner is told which, in plain words, instead of a generic failure.
describe("a receptionist invitation the database refuses", () => {
  const GENERIC = /^Could not send the invite/;

  it("Front Desk off: says so, and sends no email", async () => {
    ctx.insertError = { code: "P0001", message: "front_desk_not_enabled" };
    const r = await invitePractitionerAction(form({ email: "desk@example.test", role: "receptionist" }));
    expect(r).toEqual({
      ok: false,
      error: "Front Desk isn't switched on for this studio yet, so receptionists can't be invited. Contact Hone to turn it on.",
    });
    expect(ctx.sent).toBe(0);
  });

  it("no free seat: says so and what the owner can do", async () => {
    ctx.insertError = { code: "P0001", message: "front_desk_seat_limit_reached" };
    const r = await invitePractitionerAction(form({ email: "desk@example.test", role: "receptionist" }));
    expect(r).toEqual({
      ok: false,
      error:
        "All of this studio's front-desk seats are in use. Deactivate a receptionist or revoke a pending receptionist invitation to free one, or contact Hone for more seats.",
    });
    expect(ctx.sent).toBe(0);
  });

  it("any other P0001 keeps the generic message and never echoes the database text", async () => {
    ctx.insertError = { code: "P0001", message: "some_other_rule" };
    const r = await invitePractitionerAction(form({ email: "desk@example.test", role: "receptionist" }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(GENERIC);
      expect(r.error).not.toContain("some_other_rule");
    }
  });

  it("a non-P0001 error carrying the same words is not read as a seat refusal", async () => {
    ctx.insertError = { code: "23514", message: "front_desk_not_enabled" };
    const r = await invitePractitionerAction(form({ email: "desk@example.test", role: "receptionist" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(GENERIC);
  });
});
