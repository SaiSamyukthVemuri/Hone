import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AdminIndexPage from "@/app/admin/page";
import { signInAs } from "@/tests/helpers/role-session";

vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", async () => ({
  createAdminClient: (await import("@/tests/helpers/role-session")).adminClient,
}));

const links: [string, boolean | undefined][] = [];
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    links.push([href, prefetch]);
    return createElement("a", { href }, children);
  },
}));

it("keeps studio and booking links on demand while the audit link still prefetches", async () => {
  const created_at = "2026-01-01T00:00:00Z";
  signInAs("owner", {
    answers: {
      studios: [
        { id: "first", name: "First", slug: "example", created_at },
        { id: "second", name: "Second", slug: null, created_at },
      ],
    },
  });
  const html = await new Response(await renderToReadableStream(await AdminIndexPage({}))).text();

  expect(html).toContain("Not set");
  expect(links).toContainEqual(["/admin/audit", undefined]);
  const rows = links.filter(([href]) =>
    href.startsWith("/book/") || (href.startsWith("/admin/studios/") && href !== "/admin/studios/new"),
  );
  expect(rows).toEqual([
    ["/admin/studios/first", false],
    ["/book/example", false],
    ["/admin/studios/second", false],
  ]);
});
