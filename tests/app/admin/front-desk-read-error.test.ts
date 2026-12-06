import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const { rpc, readKey } = vi.hoisted(() => ({ rpc: vi.fn(), readKey: vi.fn() }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/rollouts/studio-front-desk", () => ({ readFrontDeskKey: readKey }));
vi.mock("@/app/admin/front-desk/actions", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc,
    from: () => ({ select: () => ({ order: () => ({ limit: async () => ({
      data: null, error: { message: "private database error" },
    }) }) }) }),
  }),
}));

import FrontDeskAdminPage from "@/app/admin/front-desk/page";

it("shows a safe retry message and no controls when the studio list fails", async () => {
  const html = renderToStaticMarkup(await FrontDeskAdminPage({ searchParams: Promise.resolve({}) }));
  expect(html).toContain('role="alert"');
  expect(html).toContain("Reload to try again");
  expect(html).not.toContain("private database error");
  expect(html).not.toContain("<form");
  expect(rpc).not.toHaveBeenCalled();
  expect(readKey).not.toHaveBeenCalled();
});
