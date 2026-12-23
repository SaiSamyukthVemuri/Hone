import { beforeEach, describe, expect, it, vi } from "vitest";

// Sam (6 Dec, #1878): "Resend" stays an explicit operator action, and it sends the same Welcome to Hone email. While the
// owner has not joined, its link is the invitation's acceptance page; once they have, it opens the studio. The automatic
// first send is one per studio (0430); this resend is the operator's deliberate extra one.

const h = vi.hoisted(() => ({
  deliver: vi.fn<(...args: unknown[]) => Promise<string>>(async () => "sent"),
  log: vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined),
  admin: true,
  owner: null as { id: string } | null,
  ownerError: null as { message: string } | null,
  filters: [] as Array<[string, string, unknown]>,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => h.admin }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: (e: unknown) => h.log(e) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/send-welcome", () => ({ deliverOwnerWelcome: h.deliver }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "op-1", email: "operator@example.test" } } }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const b = {
        select: () => b,
        eq: (col: string, val: unknown) => (h.filters.push([table, col, val]), b),
        not: (col: string, op: string, val: unknown) => (h.filters.push([table, col + " " + op, val]), b),
        limit: () => b,
        maybeSingle: async () => table === "studios"
          ? { data: { id: "studio-1", name: "Example Studio", slug: "example", owner_email: "owner@example.test" }, error: null }
          : { data: h.owner, error: h.ownerError },
      };
      return b;
    },
  }),
}));

import { resendWelcomeEmailAction } from "@/app/admin/studios/[id]/actions";

beforeEach(() => {
  h.deliver.mockClear();
  h.log.mockClear();
  h.admin = true;
  h.owner = null;
  h.ownerError = null;
  h.filters = [];
});

describe("operator resend of the Welcome to Hone email", () => {
  it("an owner who has not joined gets the acceptance link", async () => {
    expect(await resendWelcomeEmailAction("studio-1")).toEqual({ ok: true, status: "sent" });
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0][1]).toEqual({
      studioId: "studio-1", ownerDisplayName: null, ownerEmail: "owner@example.test", studioName: "Example Studio",
      plan: null, invited: true, origin: "https://app.example.test",
    });
    // The owner lookup is scoped to this studio's active, signed-up owner.
    expect(h.filters).toEqual(expect.arrayContaining([
      ["practitioners", "studio_id", "studio-1"], ["practitioners", "role", "owner"], ["practitioners", "active", true],
      ["practitioners", "user_id is", null],
    ]));
  });

  it.each(["recently_tried", "not_checked"])("a welcome that may be on its way is not sent again, and the log says blocked (%s)", async (status) => {
    h.deliver.mockResolvedValueOnce(status);
    expect(await resendWelcomeEmailAction("studio-1")).toEqual({ ok: true, status });
    expect(h.log.mock.calls[0][0]).toMatchObject({ action: "welcome_email_resent", outcome: "blocked", metadata: { delivery_result: status } });
  });

  it("an owner who has joined gets the studio link instead", async () => {
    h.owner = { id: "p-1" };
    await resendWelcomeEmailAction("studio-1");
    expect(h.deliver.mock.calls[0][1]).toMatchObject({ invited: false });
  });

  it("an unreadable owner sends nothing; a non-operator sends nothing", async () => {
    h.ownerError = { message: "down" };
    expect(await resendWelcomeEmailAction("studio-1")).toEqual({ ok: false, error: "Could not check the studio owner." });
    h.admin = false;
    expect(await resendWelcomeEmailAction("studio-1")).toEqual({ ok: false, error: "Not authorized." });
    expect(h.deliver).not.toHaveBeenCalled();
  });
});
