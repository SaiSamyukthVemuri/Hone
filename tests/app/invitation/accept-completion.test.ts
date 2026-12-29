import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
const ctx = vi.hoisted(() => ({
  result: null as unknown,
  user: { id: "session-user" } as { id: string } | null,
  error: null as { message: string } | null,
  rpc: vi.fn(),
  clearSelection: vi.fn(),
  owned: true,
  selected: [] as string[],
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: ctx.user } }) },
    from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: ctx.owned ? { id: "p1" } : null, error: null }) }; return q; },
    rpc: async () => ({ data: { status: "none" }, error: null }) }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: ctx.rpc }) }));
vi.mock("@/lib/supabase/selected-studio", () => ({ clearSelectedStudioId: ctx.clearSelection, setSelectedStudioId: async (id: string) => { ctx.selected.push(id); } }));
const { acceptInvitationAction } = await import("@/app/(auth)/accept-invitation/actions");
const consented = () => { const fd = new FormData(); fd.set("consent", "on"); return fd; };
const failed = { error: "Something went wrong. Please try again." };
beforeEach(() => {
  ctx.result = null;
  ctx.user = { id: "session-user" };
  ctx.error = null;
  ctx.rpc.mockReset();
  ctx.rpc.mockImplementation(async () => ({ data: ctx.result, error: ctx.error }));
  ctx.clearSelection.mockReset();
  ctx.owned = true;
  ctx.selected.length = 0;
});
describe("invitation completion requires an explicit command success", () => {
  it.each([
    { label: "null", result: null },
    { label: "missing status", result: {} },
    { label: "unknown status requesting chooser", result: { status: "unknown", choose_studio: true } },
  ])("refuses $label without changing studio selection", async ({ result }) => {
    ctx.result = result;
    expect(await acceptInvitationAction(null, consented())).toEqual(failed);
    expect(ctx.rpc).toHaveBeenCalledExactlyOnceWith("admin_accept_pending_invitation", { p_user_id: "session-user" });
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it.each(["linked", "already_linked"])("preserves %s dashboard completion", async (status) => {
    ctx.result = { status, choose_studio: false };
    await expect(acceptInvitationAction(null, consented())).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it.each(["linked", "already_linked"])("preserves %s multi-studio selection clearing", async (status) => {
    ctx.result = { status, choose_studio: true };
    await expect(acceptInvitationAction(null, consented())).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.clearSelection).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["conflict", "/no-access?reason=invite-conflict"],
    ["ambiguous", "/accept-invitation"],
    ["no_invitation", "/no-access"],
  ])("preserves %s refusal", async (status, target) => {
    ctx.result = { status, choose_studio: true };
    await expect(acceptInvitationAction(null, consented())).rejects.toThrow(`REDIRECT:${target}`);
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  // #1878: the Welcome to Hone email's acceptance link names its studio. After a CONFIRMED acceptance that studio is selected
  // only if they now own it. The field is a destination, never authority. The action selects it itself: Next follows a redirect
  // to the /open-studio route on the server and drops the cookie of that answer, so the owner would land in another studio.
  it.each(["linked", "already_linked"])("%s with the welcome link's studio selects it for its owner and opens the Dashboard", async (status) => {
    ctx.result = { status, choose_studio: true };
    const fd = consented();
    fd.set("studio", "22222222-2222-4222-8222-222222222222");
    await expect(acceptInvitationAction(null, fd)).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.selected).toEqual(["22222222-2222-4222-8222-222222222222"]);
    expect(ctx.clearSelection).toHaveBeenCalledTimes(1);
    expect(ctx.rpc).toHaveBeenCalledExactlyOnceWith("admin_accept_pending_invitation", { p_user_id: "session-user" });
  });
  it("a studio the person does not own is never selected", async () => {
    ctx.result = { status: "linked", choose_studio: false };
    ctx.owned = false;
    const fd = consented();
    fd.set("studio", "22222222-2222-4222-8222-222222222222");
    await expect(acceptInvitationAction(null, fd)).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.selected).toEqual([]);
  });
  it("ignores a malformed studio field and keeps the ordinary landing", async () => {
    ctx.result = { status: "linked", choose_studio: false };
    for (const bad of ["not-a-uuid", "https://evil.example", "22222222-2222-4222-8222-222222222222/../x"]) {
      const fd = consented();
      fd.set("studio", bad);
      await expect(acceptInvitationAction(null, fd)).rejects.toThrow("REDIRECT:/dashboard");
    }
  });
  it("requires consent before calling acceptance", async () => {
    expect((await acceptInvitationAction(null, new FormData()))?.error).toContain("Please confirm");
    expect(ctx.rpc).not.toHaveBeenCalled();
  });
  it("rejects signed-out acceptance before RPC", async () => {
    ctx.user = null;
    await expect(acceptInvitationAction(null, consented())).rejects.toThrow("REDIRECT:/login");
    expect(ctx.rpc).not.toHaveBeenCalled();
  });
  it("uses only authenticated identity despite forged form authority", async () => {
    ctx.result = { status: "linked" };
    const fd = consented();
    for (const key of ["user_id", "email", "studio_id", "role"]) fd.set(key, "forged");
    await expect(acceptInvitationAction(null, fd)).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.rpc).toHaveBeenCalledExactlyOnceWith("admin_accept_pending_invitation", { p_user_id: "session-user" });
  });
  it("keeps RPC failure generic even with a success payload", async () => {
    ctx.result = { status: "linked", choose_studio: true };
    ctx.error = { message: "private database detail" };
    expect(await acceptInvitationAction(null, consented())).toEqual(failed);
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
});

it("[seed 7015] the original and already linked result open the same dashboard for the same account", async () => {
  ctx.rpc.mockResolvedValueOnce({ data: { status: "linked" }, error: null })
    .mockResolvedValueOnce({ data: { status: "already_linked" }, error: null });
  await replayPair(async () => {
    await expect(acceptInvitationAction(null, consented())).rejects.toThrow("REDIRECT:/dashboard");
  });
  expect(ctx.rpc).toHaveBeenCalledTimes(2);
  expect(ctx.rpc.mock.calls[0]).toEqual(ctx.rpc.mock.calls[1]);
  expect(ctx.clearSelection).not.toHaveBeenCalled();
});
