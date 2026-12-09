import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const future = () => new Date(Date.now() + 86_400_000).toISOString();
const ctx = vi.hoisted(() => ({
  single: null as unknown,
  list: null as unknown,
  listError: null as { code: string; message: string } | null,
  calls: [] as string[],
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "session-user" } } }) },
    rpc: async (fn: string) => {
      ctx.calls.push(fn);
      if (fn === "my_pending_invitation") return { data: ctx.single, error: null };
      return { data: ctx.list, error: ctx.listError };
    },
  }),
}));
vi.mock("@/app/(auth)/accept-invitation/actions", () => ({
  acceptInvitationAction: async () => null,
  acceptChosenInvitationAction: async () => null,
}));
const { default: AcceptInvitationPage } = await import("@/app/(auth)/accept-invitation/page");
const render = async () => renderToStaticMarkup(await AcceptInvitationPage());
beforeEach(() => {
  ctx.single = { status: "ambiguous" };
  ctx.list = [
    { id: A, studio_name: "Studio A", role: "practitioner", expires_at: future() },
    { id: B, studio_name: "Studio B", role: "receptionist", expires_at: future() },
  ];
  ctx.listError = null;
  ctx.calls = [];
});
describe("accept-invitation page", () => {
  it("offers a choice between two studios, showing only each studio's name and role", async () => {
    const html = await render();
    expect(html).toContain("Studio A");
    expect(html).toContain("Studio B");
    expect(html).toContain(`value="${A}"`);
    expect(html).toContain(`value="${B}"`);
    expect(html).not.toContain("contact the studio");
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
  it("fails closed before 0447: a missing list function shows the support message and no choices", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    ctx.listError = { code: "PGRST202", message: "Could not find the function" };
    const html = await render();
    expect(html).toContain("Hone support");
    expect(html).not.toContain('name="invitation_id"');
    vi.restoreAllMocks();
  });
  it("keeps the single-invitation path unchanged and never reads the list", async () => {
    ctx.single = { status: "ok", studio_name: "Studio A", role: "practitioner" };
    const html = await render();
    expect(html).toContain("Join Studio A as practitioner");
    expect(html).not.toContain('name="invitation_id"');
    expect(ctx.calls).toEqual(["my_pending_invitation"]);
  });
  it("says each other invitation stays open until it is accepted, never that it was joined", async () => {
    const html = await render();
    expect(html).toContain("stay open until you accept each one");
  });
  it("when the database says ambiguous but every row is already past expiry here, asks to refresh instead of saying there is none", async () => {
    ctx.list = [
      { id: A, studio_name: "Studio A", role: "practitioner", expires_at: new Date(Date.now() - 1000).toISOString() },
    ];
    const html = await render();
    expect(html).toContain("Refresh this page");
    expect(html).not.toContain("no pending invitation");
    expect(html).not.toContain('name="invitation_id"');
  });
});
