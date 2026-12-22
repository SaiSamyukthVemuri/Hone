import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "owner" }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/clients", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, className }: { href: string; children?: unknown; className?: string }) => createElement("a", { href, className }, children as never), useLinkStatus: () => ({ pending: false }) };
});
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { id: "p", role: h.role }, studio: { id: "s", timezone: "America/Toronto" } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/clients/last-visit", async (original) => ({ ...(await original<object>()), readLastVisits: async () => ({ ok: true, value: new Map() }) }));
vi.mock("@/lib/clients/directory-read", async (original) => ({
  ...(await original<object>()), readDirectoryClients: async () => [], readDirectoryCount: async () => 0, readNextAppointments: async () => new Map(), readCurrentIntake: async () => new Map(),
}));
const { default: Page } = await import("@/app/(app)/clients/page");
const render = async () => renderToStaticMarkup((await Page({})) as ReactElement);

describe("the way from Clients to the follow-up list", () => {
  it("is there for the owner", async () => {
    h.role = "owner";
    expect(await render()).toMatch(/href="\/dashboard\/capacity\?view=follow-up"[^>]*>.*?Follow up/);
  });
  it("is not offered to a practitioner, who could not open it", async () => {
    h.role = "practitioner";
    const html = await render();
    expect(html).toContain("Add client");
    expect(html).not.toContain("follow-up");
  });
});
