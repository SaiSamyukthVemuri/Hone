import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import RecordsPage from "@/app/(app)/records/page";
import { signInAs } from "@/tests/helpers/role-session";

vi.mock("next/headers", () => ({ cookies: async () => new Map(), headers: async () => new Headers() }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: (await import("@/tests/helpers/role-session")).serverClient }));

const links: [string, boolean | undefined][] = [];
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    links.push([href, prefetch]);
    return createElement("a", { href }, children);
  },
  useLinkStatus: () => ({ pending: false }),
}));

it("keeps lot usage destinations without prefetching clients or sessions and leaves the purchase log automatic", async () => {
  const client = { id: "client", name: "Example", preferred_name: null };
  signInAs("owner", {
    answers: {
      session_blocks: [
        { id: "first", session: { id: "visit", client } },
        { id: "second", session: { id: "visit", client } },
        { id: "unlinked", session: null },
      ],
    },
  });
  const searchParams = Promise.resolve({ section: "sterile", lot: "A1", stock: "current" });
  const html = renderToStaticMarkup(await RecordsPage({ searchParams }));

  expect(html).toContain("Client not recorded");
  expect(links).toContainEqual(["/records?section=sterile&stock=current", undefined]);
  expect(links.filter(([href]) => href.startsWith("/clients/"))).toEqual([
    ["/clients/client", false],
    ["/clients/client/sessions/visit", false],
    ["/clients/client", false],
    ["/clients/client/sessions/visit", false],
  ]);
});
