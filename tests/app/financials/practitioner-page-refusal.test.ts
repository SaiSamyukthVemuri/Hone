import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-44 slice 1b: the owner-managed Business pages (Analytics, revenue
// statements, capacity, financials) refuse a practitioner who opens the URL
// directly. The refusal is in place (never a redirect), names the owner, and
// happens before any database client is constructed, so no studio money or
// capacity figure can reach the RSC payload. Synthetic ids only.

const h = vi.hoisted(() => ({
  identity: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requirePractitionerWithStudio: h.identity,
  getCurrentPractitionerWithStudio: h.identity,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.createClient }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: h.createAdminClient }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  redirect: h.redirect,
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PageModule = { default: (p: any) => unknown };
const PAGES: Record<string, () => Promise<PageModule>> = {
  "/financials": () => import("@/app/(app)/financials/page"),
  "/financials/statement": () => import("@/app/(app)/financials/statement/page"),
  "/financials/statements": () => import("@/app/(app)/financials/statements/page"),
  "/financials/statements/[clientId]": () => import("@/app/(app)/financials/statements/[clientId]/page"),
  "/financials/statements/[clientId]/print": () => import("@/app/(app)/financials/statements/[clientId]/print/page"),
  "/financials/analytics": () => import("@/app/(app)/financials/analytics/page"),
  "/financials/analytics/clients": () => import("@/app/(app)/financials/analytics/clients/page"),
  "/financials/analytics/print": () => import("@/app/(app)/financials/analytics/print/page"),
  "/financials/analytics/waitlist": () => import("@/app/(app)/financials/analytics/waitlist/page"),
  "/dashboard/capacity": () => import("@/app/(app)/dashboard/capacity/page"),
};

async function resolve(node: unknown, depth = 0): Promise<unknown> {
  if (depth > 6) return node;
  if (isValidElement(node) && typeof node.type === "function") {
    const out = await (node.type as (p: unknown) => unknown)(node.props);
    return resolve(out, depth + 1);
  }
  return node;
}

describe("HON-44: owner-managed Business pages refuse a practitioner by direct URL", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.identity.mockResolvedValue({
      practitioner: { id: "p-1", role: "practitioner", active: true, user_id: "u-1" },
      studio: { id: "s-1", name: "Synthetic Studio", slug: "synthetic", timezone: "UTC" },
      user: { id: "u-1" },
    });
  });

  it.each(Object.keys(PAGES))("%s shows an owner-only message and reads nothing", async (route) => {
    const mod = await PAGES[route]();
    const out = await resolve(
      await mod.default({
        searchParams: Promise.resolve({}),
        params: Promise.resolve({ clientId: "00000000-0000-4000-8000-0000000000c1" }),
      }),
    );
    expect(h.redirect, route).not.toHaveBeenCalled();
    const html = renderToStaticMarkup(out as ReactElement);
    expect(html, route).toMatch(/Only (the )?studio owners? can see/);
    expect(html, route).not.toContain("Synthetic Studio");
    expect(h.createClient, route).not.toHaveBeenCalled();
    expect(h.createAdminClient, route).not.toHaveBeenCalled();
  });
});
