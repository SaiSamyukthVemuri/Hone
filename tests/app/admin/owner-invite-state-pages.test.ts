import { renderToReadableStream } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin-server";
import AdminStudioPage from "@/app/admin/studios/[id]/page";
import StudiosPage from "@/app/admin/studios/page";
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/admin/studio-list-sign-in", () => ({ loadStudioListSignIns: async () => new Map() }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));

const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const day = 86_400_000;
const ctx = { status: "pending", expires: -day, practitioners: 0 };
beforeEach(() => {
  Object.assign(ctx, { status: "pending", expires: -day, practitioners: 0 });
  vi.mocked(createAdminClient).mockImplementation(() => ({
    from(table: string) {
      const studio = { id: STUDIO, name: "Studio A", slug: "a", timezone: "UTC", owner_email: "owner@example.test",
        created_at: "2026-12-01T00:00:00Z", practitioners: [{ count: ctx.practitioners }] };
      const listed = { ...studio, practitioners: ctx.practitioners ? [{ display_name: "Owner", role: "owner", active: true }] : [] };
      const list = table === "studios" ? [listed] : table === "pending_invitations"
        ? [{ studio_id: STUDIO, status: ctx.status, expires_at: new Date(Date.now() + ctx.expires).toISOString() }] : [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gt", "gte", "lt", "in", "is", "not", "or", "order", "limit", "range"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: table === "studios" ? studio : null, error: null });
      q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: list, count: list.length, error: null }).then(done);
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }) as unknown as ReturnType<typeof createAdminClient>);
});
async function html(page: Promise<React.ReactElement>) {
  return new Response(await renderToReadableStream(await page)).text();
}
const detail = () => html(AdminStudioPage({ params: Promise.resolve({ id: STUDIO }) }) as Promise<React.ReactElement>);

it("a lapsed owner invitation reads Expired on both Admin pages, with Send a new invitation as the only owner email action", async () => {
  const page = await detail();
  expect(page).toContain(">Expired<");
  expect(page).toContain("Send a new invitation");
  expect(page).not.toContain("Resend welcome email");
  const index = await html(StudiosPage({}) as Promise<React.ReactElement>);
  expect(index).toContain("Invitation expired");
  expect(index).not.toContain("Until");
});
it("a cancelled owner invitation reads Cancelled and can be sent again", async () => {
  ctx.status = "revoked";
  const page = await detail();
  expect(page).toContain(">Cancelled<");
  expect(page).toContain("Send a new invitation");
});
it.each([["open", "pending", day, 0], ["accepted", "accepted", -day, 1], ["lapsed co-owner of a joined studio", "pending", -day, 1]])(
  "CONTROL: %s keeps Resend welcome email", async (_label, status, expires, practitioners) => {
    Object.assign(ctx, { status, expires, practitioners });
    const page = await detail();
    expect(page).toContain("Resend welcome email");
    expect(page).not.toContain("Send a new invitation");
    expect(page).not.toContain(">Expired<");
    expect(await html(StudiosPage({}) as Promise<React.ReactElement>)).not.toContain("Invitation expired");
  });
