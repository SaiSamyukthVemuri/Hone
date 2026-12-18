import { beforeEach, describe, expect, it, vi } from "vitest";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const future = () => new Date(Date.now() + 86_400_000).toISOString();
const ctx = vi.hoisted(() => ({
  user: { id: "session-user" } as { id: string } | null,
  list: null as unknown,
  listError: null as { code?: string; message: string } | null,
  result: null as unknown,
  error: null as { code?: string; message: string } | null,
  sessionRpc: vi.fn(),
  adminRpc: vi.fn(),
  clearSelection: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: ctx.user } }) }, rpc: ctx.sessionRpc }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: ctx.adminRpc }) }));
vi.mock("@/lib/supabase/selected-studio", () => ({ clearSelectedStudioId: ctx.clearSelection }));
vi.mock("@/lib/desk/flag", () => ({ isDeskEnabled: () => false, DESK_NOT_ENABLED_REASON: "front-desk-not-enabled" }));
const { acceptChosenInvitationAction } = await import("@/app/(auth)/accept-invitation/actions");
const { loadInvitationChoices } = await import("@/lib/auth/invitation-choices");
const twoStudios = () => [
  { id: A, studio_name: "Studio A", role: "practitioner", expires_at: future() },
  { id: B, studio_name: "Studio B", role: "receptionist", expires_at: future() },
];
const choose = (id: string | null, extra: Record<string, string> = {}) => {
  const fd = new FormData();
  fd.set("consent", "on");
  if (id !== null) fd.set("invitation_id", id);
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
};
beforeEach(() => {
  ctx.user = { id: "session-user" };
  ctx.list = twoStudios();
  ctx.listError = null;
  ctx.result = { status: "linked", choose_studio: false };
  ctx.error = null;
  ctx.sessionRpc.mockReset();
  ctx.sessionRpc.mockImplementation(async () => ({ data: ctx.list, error: ctx.listError }));
  ctx.adminRpc.mockReset();
  ctx.adminRpc.mockImplementation(async () => ({ data: ctx.result, error: ctx.error }));
  ctx.clearSelection.mockReset();
});
describe("loadInvitationChoices", () => {
  const client = () => ({ rpc: ctx.sessionRpc }) as unknown as Parameters<typeof loadInvitationChoices>[0];
  it("lists two studios with only the studio name, role and id", async () => {
    const r = await loadInvitationChoices(client());
    expect(ctx.sessionRpc).toHaveBeenCalledExactlyOnceWith("my_pending_invitations");
    expect(r).toEqual({
      status: "ok",
      choices: [
        { id: A, studioName: "Studio A", role: "practitioner" },
        { id: B, studioName: "Studio B", role: "receptionist" },
      ],
    });
  });
  it("never shows an invitation whose expiry has passed, or one without a valid id", async () => {
    ctx.list = [
      { id: A, studio_name: "Studio A", role: "practitioner", expires_at: new Date(Date.now() - 1000).toISOString() },
      { id: "not-a-uuid", studio_name: "Studio X", role: "practitioner", expires_at: future() },
      { id: B, studio_name: "Studio B", role: "practitioner", expires_at: future() },
    ];
    const r = await loadInvitationChoices(client());
    expect(r).toEqual({ status: "ok", choices: [{ id: B, studioName: "Studio B", role: "practitioner" }] });
  });
  it.each([
    { label: "the function is missing (before 0447 is applied)", error: { code: "PGRST202", message: "Could not find the function" } },
    { label: "the read failed", error: { code: "57014", message: "canceling statement for someone@example.com" } },
  ])("fails closed when $label", async ({ error }) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    ctx.listError = error;
    expect(await loadInvitationChoices(client())).toEqual({ status: "unavailable", missing: error.code === "PGRST202" });
    expect(String(spy.mock.calls[0]?.[0])).not.toContain("someone@example.com");
    spy.mockRestore();
  });
  it("fails closed on a payload that is not a list", async () => {
    ctx.list = { status: "ok" };
    expect(await loadInvitationChoices(client())).toEqual({ status: "unavailable", missing: false });
  });
});
describe("acceptChosenInvitationAction", () => {
  it("accepts only the chosen invitation of two, by id, for the session user", async () => {
    await expect(acceptChosenInvitationAction(null, choose(B))).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.sessionRpc).toHaveBeenCalledExactlyOnceWith("my_pending_invitations");
    expect(ctx.adminRpc).toHaveBeenCalledExactlyOnceWith("admin_accept_pending_invitation", {
      p_user_id: "session-user",
      p_invitation_id: B,
    });
  });
  it("ignores a forged email, studio, role or user in the form", async () => {
    const fd = choose(A, { email: "forged@example.com", studio_id: OTHER, role: "owner", user_id: "forged" });
    await expect(acceptChosenInvitationAction(null, fd)).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.adminRpc).toHaveBeenCalledExactlyOnceWith("admin_accept_pending_invitation", {
      p_user_id: "session-user",
      p_invitation_id: A,
    });
  });
  it("refuses an invitation id that is not one of the session user's, without calling acceptance", async () => {
    const r = await acceptChosenInvitationAction(null, choose(OTHER));
    expect(r?.error).toMatch(/no longer available/);
    expect(ctx.adminRpc).not.toHaveBeenCalled();
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it("refuses a forged id the database rejects as another address's", async () => {
    ctx.list = [...twoStudios(), { id: OTHER, studio_name: "Studio C", role: "practitioner", expires_at: future() }];
    ctx.result = { status: "no_invitation", choose_studio: false };
    const r = await acceptChosenInvitationAction(null, choose(OTHER));
    expect(r?.error).toMatch(/no longer available/);
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it("refuses an expired invitation with a clear message", async () => {
    ctx.result = { status: "expired", choose_studio: false };
    const r = await acceptChosenInvitationAction(null, choose(A));
    expect(r?.error).toMatch(/expired/);
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it.each([null, "", "not-a-uuid"])("refuses a missing or malformed id %j before any read", async (id) => {
    const r = await acceptChosenInvitationAction(null, choose(id));
    expect(r?.error).toMatch(/Choose/);
    expect(ctx.sessionRpc).not.toHaveBeenCalled();
    expect(ctx.adminRpc).not.toHaveBeenCalled();
  });
  it("requires consent before any read", async () => {
    const fd = new FormData();
    fd.set("invitation_id", A);
    expect((await acceptChosenInvitationAction(null, fd))?.error).toContain("Please confirm");
    expect(ctx.sessionRpc).not.toHaveBeenCalled();
  });
  it("rejects a signed-out caller before any read", async () => {
    ctx.user = null;
    await expect(acceptChosenInvitationAction(null, choose(A))).rejects.toThrow("REDIRECT:/login");
    expect(ctx.sessionRpc).not.toHaveBeenCalled();
    expect(ctx.adminRpc).not.toHaveBeenCalled();
  });
  it("fails closed before 0447: a missing list function stops before acceptance", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    ctx.listError = { code: "PGRST202", message: "Could not find the function public.my_pending_invitations" };
    const r = await acceptChosenInvitationAction(null, choose(A));
    expect(r?.error).toMatch(/contact the studio or Hone support/);
    expect(ctx.adminRpc).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
  it("fails closed before 0447: a missing by-id acceptance gives a clear message, never success", async () => {
    ctx.error = { code: "PGRST202", message: "Could not find the function" };
    ctx.result = { status: "linked" };
    const r = await acceptChosenInvitationAction(null, choose(A));
    expect(r?.error).toMatch(/contact the studio or Hone support/);
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it("keeps any other acceptance failure generic", async () => {
    ctx.error = { code: "XX000", message: "private database detail" };
    expect(await acceptChosenInvitationAction(null, choose(A))).toEqual({ error: "Something went wrong. Please try again." });
  });
  it("routes a conflict to the support message", async () => {
    ctx.result = { status: "conflict", choose_studio: false };
    await expect(acceptChosenInvitationAction(null, choose(A))).rejects.toThrow("REDIRECT:/no-access?reason=invite-conflict");
  });
  it("clears the studio selection when the person now belongs to several studios", async () => {
    ctx.result = { status: "linked", choose_studio: true };
    await expect(acceptChosenInvitationAction(null, choose(A))).rejects.toThrow("REDIRECT:/dashboard");
    expect(ctx.clearSelection).toHaveBeenCalledTimes(1);
  });
  it("the page showed A; A expired and B invited before submit: nothing is linked, B included", async () => {
    ctx.list = [{ id: B, studio_name: "Studio B", role: "practitioner", expires_at: future() }];
    const r = await acceptChosenInvitationAction(null, choose(A));
    expect(r?.error).toMatch(/no longer available/);
    expect(ctx.adminRpc).not.toHaveBeenCalled();
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it.each(["front_desk_off", "seat_limit"])("a chosen receptionist invitation the Front Desk refuses (%s) says so, and links nothing", async (status) => {
    ctx.result = { status };
    await expect(acceptChosenInvitationAction(null, choose(B))).rejects.toThrow("REDIRECT:/no-access?reason=front-desk-unavailable");
    expect(ctx.clearSelection).not.toHaveBeenCalled();
  });
  it("a linked receptionist with the desk switched off for this deployment is told so, never sent to /dashboard", async () => {
    ctx.result = { status: "linked", role: "receptionist", choose_studio: false };
    await expect(acceptChosenInvitationAction(null, choose(B))).rejects.toThrow("REDIRECT:/no-access?reason=front-desk-not-enabled");
  });
});
