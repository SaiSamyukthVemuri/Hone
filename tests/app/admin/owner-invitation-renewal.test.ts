import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only. An owner invitation lasts 14 days (0447). When it expired or was cancelled, nobody could invite the
// owner of an Admin-made studio again: Admin said "Pending" and the resend mailed a dead link.

const h = vi.hoisted(() => ({
  admin: true,
  ownerJoined: false,
  invites: [] as Array<{ studio_id: string; email: string; role: string; status: string; display_name: string | null; created_at: string; expires_at: string }>,
  secondStudio: false,
  expireFails: false,
  queue: "none" as string,
  rpcs: [] as Array<[string, Record<string, unknown>]>,
  deliver: vi.fn(async (..._args: unknown[]): Promise<string> => "sent"),
  log: vi.fn(async (_e: Record<string, unknown>) => undefined),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => h.admin }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: h.log }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/send-welcome", () => ({ deliverOwnerWelcome: h.deliver }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "op-1", email: "operator@example.test" } } }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const eqs: Record<string, unknown> = {};
      const rows = () => h.invites.filter((r) => Object.entries(eqs).every(([k, v]) => r[k as keyof typeof r] === v));
      const b = {
        select: () => b,
        eq: (col: string, val: unknown) => ((eqs[col] = val), b),
        not: () => b,
        limit: () => b,
        maybeSingle: async () => table === "studios"
          ? { data: { id: "studio-1", name: "Example Studio", slug: "example", owner_email: "owner@example.test" }, error: null }
          : { data: h.ownerJoined ? { id: "p-1" } : null, error: null },
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: table === "pending_invitations" ? rows() : [], error: null }).then(done),
      };
      return b;
    },
    // 0447 and 0437 in order: the sweeper ends only lapsed rows of that studio and address; the invite command asks before
    // a second studio, then the one-pending-per-studio-and-address index decides.
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.rpcs.push([fn, args]);
      if (fn === "expire_pending_invitations") {
        if (h.expireFails) return { data: null, error: { code: "57014" } };
        for (const r of h.invites) {
          if (r.status === "pending" && Date.parse(r.expires_at) <= Date.now() && r.studio_id === args.p_studio_id && r.email === args.p_email) r.status = "expired";
        }
        return { data: 1, error: null };
      }
      if (fn === "hone_admin_invite_studio_owner") {
        if (h.secondStudio && !args.p_second_studio) return { data: "needs_confirmation", error: null };
        if (h.invites.some((r) => r.status === "pending" && r.studio_id === args.p_studio && r.email === args.p_email)) return { data: null, error: { code: "23505" } };
        h.invites.push(invite({ display_name: args.p_display_name as string | null }));
        return { data: "invited", error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
  }),
}));

const day = 86_400_000;
function invite(over: Partial<(typeof h.invites)[number]> = {}) {
  return {
    studio_id: "studio-1", email: "owner@example.test", role: "owner", status: "pending", display_name: "Ada", created_at: new Date(Date.now()).toISOString(),
    expires_at: new Date(Date.now() + 14 * day).toISOString(), ...over,
  };
}
const lapsed = () => invite({ expires_at: new Date(Date.now() - day).toISOString() });

import { resendWelcomeEmailAction, sendNewOwnerInvitationAction } from "@/app/admin/studios/[id]/actions";
import { ownerInviteStatus } from "@/lib/studios/owner-invite-status";

beforeEach(() => {
  Object.assign(h, { admin: true, ownerJoined: false, invites: [lapsed()], secondStudio: false, expireFails: false, rpcs: [] });
  h.deliver.mockReset().mockResolvedValue("sent");
  h.log.mockClear();
});
const live = () => h.invites.filter((r) => r.status === "pending" && Date.parse(r.expires_at) > Date.now());

describe("the owner invitation state Admin shows", () => {
  const now = new Date("2026-12-22T00:00:00Z");
  const row = (status: string, expires_at: string | null = "2026-12-30T00:00:00Z") => ({ status, expires_at });
  it.each([
    ["accepted", [row("expired"), row("accepted")]],
    ["pending", [row("expired"), row("pending")]],
    ["pending", [row("pending", null)]],
    ["expired", [row("pending", "2026-12-21T00:00:00Z")]],
    ["expired", [row("expired")]],
    ["cancelled", [row("revoked")]],
    ["none", []],
  ])("%s", (expected, rows) => {
    expect(ownerInviteStatus(rows, now)).toBe(expected);
  });
});

describe("Send a new invitation", () => {
  it.each([["expired", () => [lapsed()]], ["cancelled", () => [invite({ status: "revoked" })]]])(
    "an %s invitation is replaced by one fresh invitation for the same owner, and one email is sent",
    async (_label, rows) => {
      h.invites = rows();
      expect(await sendNewOwnerInvitationAction("studio-1")).toEqual({ ok: true, status: "sent" });
      expect(live()).toHaveLength(1);
      expect(live()[0]).toMatchObject({ email: "owner@example.test", role: "owner", display_name: "Ada" });
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliver.mock.calls[0][1]).toEqual({
        studioId: "studio-1", ownerDisplayName: "Ada", ownerEmail: "owner@example.test", studioName: "Example Studio",
        plan: null, invited: true, origin: "https://app.example.test",
      });
      expect(h.log).toHaveBeenLastCalledWith(expect.objectContaining({ action: "owner_invitation_renewed", outcome: "succeeded", studioId: "studio-1" }));
      expect(JSON.stringify(h.log.mock.calls)).not.toContain("owner@example.test");
    },
  );

  it("uses the name on the newest earlier invitation", async () => {
    h.invites = [invite({ status: "revoked", display_name: "Old name", created_at: "2026-10-01T00:00:00Z" }), lapsed()];
    await sendNewOwnerInvitationAction("studio-1");
    expect(live()[0].display_name).toBe("Ada");
  });

  it("[seed 6708] pressing it twice at once makes one invitation and sends one email", async () => {
    const results = await replayPair(() => sendNewOwnerInvitationAction("studio-1"));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(live()).toHaveLength(1);
    expect(h.deliver).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the owner has joined", () => { h.ownerJoined = true; }],
    ["an owner invitation was accepted", () => { h.invites.push(invite({ status: "accepted" })); }],
    ["an invitation is still open", () => { h.invites.push(invite()); }],
    ["there was never an owner invitation", () => { h.invites = []; }],
  ])("does nothing when %s", async (_label, change) => {
    change();
    const before = JSON.stringify(h.invites);
    expect((await sendNewOwnerInvitationAction("studio-1")).ok).toBe(false);
    expect(JSON.stringify(h.invites)).toBe(before);
    expect(h.rpcs).toEqual([]);
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("touches only this studio's invitation for this address", async () => {
    const others = [{ ...lapsed(), studio_id: "studio-2" }, { ...lapsed(), email: "colleague@example.test", role: "practitioner" }];
    h.invites.push(...others);
    await sendNewOwnerInvitationAction("studio-1");
    expect(others.map((r) => r.status)).toEqual(["pending", "pending"]);
    for (const [, args] of h.rpcs) expect(args.p_studio_id ?? args.p_studio).toBe("studio-1");
  });

  it("asks before a second studio, then follows the operator's confirmation", async () => {
    h.secondStudio = true;
    const asked = await sendNewOwnerInvitationAction("studio-1");
    expect(asked).toMatchObject({ ok: false, needsConfirmation: true });
    expect(live()).toHaveLength(0);
    expect(h.deliver).not.toHaveBeenCalled();
    expect(await sendNewOwnerInvitationAction("studio-1", true)).toEqual({ ok: true, status: "sent" });
    expect(live()).toHaveLength(1);
  });

  it("a non-operator is refused and logged; a database failure sends nothing", async () => {
    h.admin = false;
    expect(await sendNewOwnerInvitationAction("studio-1")).toEqual({ ok: false, error: "Not authorized." });
    expect(h.log).toHaveBeenLastCalledWith(expect.objectContaining({ action: "owner_invitation_renewed", outcome: "blocked" }));
    h.admin = true;
    h.expireFails = true;
    expect((await sendNewOwnerInvitationAction("studio-1")).ok).toBe(false);
    expect(live()).toHaveLength(0);
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("keeps the new invitation when the email fails, and says so", async () => {
    h.deliver.mockResolvedValue("failed");
    expect(await sendNewOwnerInvitationAction("studio-1")).toEqual({ ok: true, status: "failed" });
    expect(live()).toHaveLength(1);
    const { sanitizeAdminAuditMetadata } = await vi.importActual<typeof import("@/lib/audit/admin-actions")>("@/lib/audit/admin-actions");
    const kept = () => sanitizeAdminAuditMetadata(h.log.mock.calls.at(-1)![0].metadata as Record<string, unknown>);
    expect(kept()).toEqual({ delivery_result: "failed" });
    h.deliver.mockResolvedValue("sent");
    expect(await resendWelcomeEmailAction("studio-1")).toEqual({ ok: true, status: "sent" });
    expect(kept()).toEqual({ slug: "example", delivery_result: "sent" });
  });

  it("Resend welcome never mails a link that no longer works", async () => {
    expect(await resendWelcomeEmailAction("studio-1")).toEqual({ ok: false, error: "The owner's invitation no longer works. Send a new invitation instead." });
    expect(h.deliver).not.toHaveBeenCalled();
  });
});

it("[seed 6709] a competing welcome claim cannot renew the invitation again", async () => {
  h.invites = [invite()];
  h.deliver.mockResolvedValueOnce("sent").mockResolvedValueOnce("already_in_progress");
  const results = await replayPair(() => resendWelcomeEmailAction("studio-1"));
  expect(results.map(result => result.status).sort()).toEqual(["already_in_progress", "sent"]);
  expect(live()).toHaveLength(1);
  expect(h.rpcs).toHaveLength(0);
});
