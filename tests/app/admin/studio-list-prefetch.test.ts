import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";
import StudiosPage from "@/app/admin/studios/page";
import { loadStudios } from "@/lib/admin/studios";
import { record } from "@/tests/lib/admin/fixtures";

vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/admin/studio-list-sign-in", () => ({ loadStudioListSignIns: vi.fn(async () => new Map()) }));
vi.mock("@/lib/admin/studios", () => ({ loadStudios: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));

const links: [string, boolean | undefined][] = [];
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    links.push([href, prefetch]);
    return createElement("a", { href }, children);
  },
}));

it("asks for a studio's page only when its row is pressed", async () => {
  vi.mocked(loadStudios).mockResolvedValue({ studios: [record({ id: "first" }), record({ id: "second" })], unread: [] });
  await new Response(await renderToReadableStream(await StudiosPage({}))).text();
  const rows = links.filter(([href]) => /^\/admin\/studios\/(first|second)$/.test(href));
  expect(rows.sort()).toEqual([["/admin/studios/first", false], ["/admin/studios/second", false]]);
});
