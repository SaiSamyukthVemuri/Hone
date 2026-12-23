import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only. An invitation lasts 14 days (0447) but its row still reads "pending". The Team page must say it
// expired, and inviting the same person again must work without revoking first.

const day = 86_400_000;
const ctx = vi.hoisted(() => ({
  invites: [] as Array<Record<string, unknown>>,
  endError: null as null | { code: string },
  insertError: null as null | { code: string },
  sent: 0,
  capAllowed: true,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rate-limit/public", () => ({ STUDIO_DAILY_INVITATION_LIMIT: 50, limitStudioInvitations: async () => ({ allowed: ctx.capAllowed }) }));
vi.mock("@/lib/subscriptions/owner-team-seats", () => ({ getOwnerTeamSeats: async () => null }));
vi.mock("@/lib/team-seats/front-desk-rollout", () => ({ readReceptionistInvites: async () => "off" }));
vi.mock("@/lib/appointments/review-link", () => ({ shouldShowReviewLink: async () => false }));
vi.mock("@/components/confirm-action-form", () => ({
  ConfirmActionForm: (p: { triggerLabel: string; description: string }) => `[${p.triggerLabel}: ${p.description}]`,
}));
vi.mock("@/app/(app)/settings/team/InviteForm", () => ({ InviteForm: () => null }));
vi.mock("@/lib/email/client", () => ({
  getResendTransport: () => ({ emails: { send: async () => ((ctx.sent += 1), { data: { id: "m" }, error: null }) } }),
  FROM_ADDRESS: "Hone <noreply@example.test>",
}));
const who = {
  practitioner: { id: "owner-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
  studio: { id: "studio-1", name: "Synthetic Studio" },
};
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => who,
  requirePractitionerWithStudio: async () => who,
  getPractitionersForStudio: async () => [],
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      let like: RegExp | null = null;
      const rows = () => table === "pending_invitations" ? ctx.invites.filter((r) => r.status === "pending" && (!like || like.test(String(r.email)))) : [];
      const b: Record<string, unknown> = {};
      const eqs: Record<string, unknown> = {};
      for (const m of ["select", "order"]) b[m] = () => b;
      // PostgreSQL ILIKE: a backslash escapes, _ is any one character and % is any run.
      b.ilike = (_col: string, pattern: string) => {
        like = new RegExp("^" + pattern.replace(/\\(.)|([_%])|([^\w@-])/g, (_m, lit?: string, wild?: string, other?: string) =>
          wild ? (wild === "_" ? "." : ".*") : lit ? (/\w/.test(lit) ? lit : "\\" + lit) : "\\" + other) + "$", "i");
        return b;
      };
      b.eq = (col: string, val: unknown) => ((eqs[col] = val), b);
      // The owner's own update policy: only a row of this studio that is pending and already lapsed is closed.
      b.update = (patch: Record<string, unknown>) => ({ ...b, eq(col: string, val: unknown) { eqs[col] = val; return this; },
        lte: async (col: string, at: string) => {
          if (ctx.endError) return { error: ctx.endError };
          expect(eqs.studio_id).toBe("studio-1");
          for (const r of ctx.invites) if (r.id === eqs.id && r.status === eqs.status && String(r[col]) <= at) Object.assign(r, patch);
          return { error: null };
        } });
      b.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      b.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(done);
      b.insert = async (row: Record<string, unknown>) => {
        if (ctx.insertError) return { error: ctx.insertError };
        if (ctx.invites.some((r) => r.status === "pending" && r.email === row.email)) return { error: { code: "23505" } };
        ctx.invites.push({ ...row, id: "new", expires_at: new Date(Date.now() + 14 * day).toISOString() });
        return { error: null };
      };
      return b;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("no elevated access is needed"); } }));
const { invitePractitionerAction } = await import("@/app/(app)/settings/team/actions");
const { default: TeamSettingsPage } = await import("@/app/(app)/settings/team/page");

const row = (over: Record<string, unknown> = {}) => ({
  id: "old", email: "ada@example.test", role: "practitioner", status: "pending", display_name: "Ada",
  created_at: new Date(Date.now() - 20 * day).toISOString(), expires_at: new Date(Date.now() - 6 * day).toISOString(), ...over,
});
const open = () => row({ id: "open", email: "bo@example.test", expires_at: new Date(Date.now() + day).toISOString() });
function invite(email = "Ada@example.test") {
  const f = new FormData();
  f.set("email", email);
  f.set("role", "practitioner");
  return invitePractitionerAction(f);
}
beforeEach(() => {
  Object.assign(ctx, { invites: [row()], endError: null, insertError: null, sent: 0, capAllowed: true });
});

describe("an expired team invitation", () => {
  it("is shown as expired, is not counted as waiting, and tells the owner what to do", async () => {
    ctx.invites = [row(), open()];
    const html = renderToStaticMarkup(await TeamSettingsPage());
    expect(html).toContain("1 waiting. 1 expired.");
    expect(html.match(/Expired\. Invite them again to send a new one\./g)).toHaveLength(1);
    expect(html).toContain("[Remove: ");
    expect(html).toContain("[Revoke: ");
  });

  it("CONTROL: with only open invitations nothing says expired", async () => {
    ctx.invites = [open()];
    const html = renderToStaticMarkup(await TeamSettingsPage());
    expect(html).toContain("1 waiting.");
    expect(html).not.toMatch(/expired/i);
  });

  it("can be sent again in one step: the old one ends, one new one is recorded and one email goes out", async () => {
    expect(await invite()).toEqual({ ok: true, email: "ada@example.test", emailed: true });
    expect(ctx.invites.map((r) => r.status)).toEqual(["revoked", "pending"]);
    expect(ctx.sent).toBe(1);
  });

  it("CONTROL: an open invitation is still refused and nothing is ended", async () => {
    ctx.invites = [{ ...open(), email: "ada@example.test" }];
    expect(await invite()).toEqual({ ok: false, error: "ada@example.test already has a pending invite at this studio." });
    expect(ctx.invites.map((r) => r.status)).toEqual(["pending"]);
    expect(ctx.sent).toBe(0);
  });

  it("an underscore in an address never reaches another person's expired invitation", async () => {
    ctx.invites = [row({ id: "other", email: "annaxlee@example.test" })];
    expect(await invite("anna_lee@example.test")).toEqual({ ok: true, email: "anna_lee@example.test", emailed: true });
    expect(ctx.invites.map((r) => [r.email, r.status])).toEqual([["annaxlee@example.test", "pending"], ["anna_lee@example.test", "pending"]]);
    expect(ctx.sent).toBe(1);
  });

  it("the daily cap, a seat refusal and a database failure each still stop the email", async () => {
    ctx.capAllowed = false;
    expect((await invite()).ok).toBe(false);
    expect(ctx.invites.map((r) => r.status)).toEqual(["pending"]);
    ctx.capAllowed = true;
    ctx.endError = { code: "57014" };
    expect((await invite()).ok).toBe(false);
    ctx.endError = null;
    ctx.insertError = { code: "HN001" };
    expect((await invite()).ok).toBe(false);
    expect(ctx.sent).toBe(0);
  });
});
