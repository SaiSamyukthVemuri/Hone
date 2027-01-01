import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), notFound: () => { throw new Error("not found"); }, redirect: (url: string) => { throw new Error("redirect " + url); } }));
vi.mock("next/link", async () => {
  const react = await import("react");
  return { default: (props: { href: string; children?: ReactNode }) => react.createElement("a", { href: props.href }, props.children) };
});
vi.mock("@/app/(app)/clients/[id]/portal-link-actions", () => ({ sendPortalLinkAction: async () => ({ ok: false, error: "x" }) }));
const activeSession = vi.hoisted(() => ({ value: null as { studioId: string } | null }));
vi.mock("@/lib/portal/session", () => ({ getCurrentPortalSession: async () => activeSession.value }));
const studioRow = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
vi.mock("@/lib/booking/queries", () => ({ getStudioBySlug: async () => studioRow.value }));
vi.mock("@/app/_components/MarketingFooter", () => ({ MarketingFooter: () => null }));
vi.mock("./LoginForm", () => ({ PortalLoginForm: () => null }));
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { PortalAccessCard } = await import("@/app/(app)/clients/[id]/PortalAccessCard");
const { TodayPortalLinkButton } = await import("@/app/(app)/dashboard/TodayPortalLinkButton");
const { PORTAL_OFF_STAFF_MESSAGE } = await import("@/lib/booking/client-self-service-policy");
const cardProps = {
  clientId: "c1", portalLoginUrl: "https://example.test/portal/login?studio=s", clientHasEmail: true,
  lastLinkSentAt: null, lastSeenAt: null,
};
const html = (el: unknown) => renderToStaticMarkup(el as never);
describe("PortalAccessCard (client page)", () => {
  it("DEFAULT (flag absent): Send and Copy are offered, no off status", () => {
    const out = html(createElement(PortalAccessCard, cardProps));
    expect(out).toContain("Send portal link");
    expect(out).toContain("Copy login URL");
    expect(out).not.toContain("portal-off-status");
  });
  it("portal off: the status replaces Send and Copy, and says what still works", () => {
    const out = html(createElement(PortalAccessCard, { ...cardProps, portalEnabled: false }));
    expect(out).toContain("portal-off-status");
    expect(out).toContain(PORTAL_OFF_STAFF_MESSAGE);
    expect(out).not.toContain("Send portal link");
    expect(out).not.toContain("Copy login URL");
    expect(out).not.toContain("Add an email to this client");
  });
});
describe("TodayPortalLinkButton (Today roster)", () => {
  it("DEFAULT: an enabled Send portal link button", () => {
    const out = html(createElement(TodayPortalLinkButton, { clientId: "c1", clientHasEmail: true }));
    expect(out).toContain("Send portal link");
    expect(out).not.toContain('disabled=""');
    expect(out).not.toContain("today-portal-off");
  });
  it("portal off: disabled, with the reason, even when the client has an email", () => {
    const out = html(createElement(TodayPortalLinkButton, { clientId: "c1", clientHasEmail: true, portalEnabled: false }));
    expect(out).toContain('disabled=""');
    expect(out).toContain("today-portal-off");
    expect(out).toContain("Client portal is off for your studio");
  });
});
describe("/portal/login page", () => {
  async function render(studio: Record<string, unknown> | null, slug: string | string[] = "synthetic") {
    studioRow.value = studio;
    const mod = await import("@/app/portal/login/page");
    const el = await mod.default({ searchParams: Promise.resolve({ studio: slug }) });
    return html(el);
  }
  it("refuses duplicate and blank studio login scopes with or without a signed-in client", async () => {
    try {
      for (const session of [null, { studioId: "another-studio" }]) {
        activeSession.value = session;
        await expect(render(null, ["other", "other"])).rejects.toThrow("not found");
        await expect(render(null, ["other", "another-studio"])).rejects.toThrow("not found");
        await expect(render(null, " ")).rejects.toThrow("not found");
      }
    } finally {
      activeSession.value = null;
    }
  });
  it("keeps a matched login scoped across the redirect in case another tab switches sessions", async () => {
    activeSession.value = { studioId: "s1" };
    try {
      await expect(render({ id: "s1", name: "Synthetic" })).rejects.toThrow("redirect /portal?studio=synthetic");
    } finally {
      activeSession.value = null;
    }
  });
  it("an existing session at another studio cannot redirect a studio-scoped login", async () => {
    activeSession.value = { studioId: "another-studio" };
    try {
      expect(await render({ id: "s1", name: "Requested Studio" })).toContain("Sign in to your Requested Studio portal");
    } finally {
      activeSession.value = null;
    }
  });
  it("portal off: the explanation, no form promise of an email", async () => {
    const out = await render({ id: "s1", name: "Synthetic Studio", client_portal_enabled: false });
    expect(out).toContain("portal-login-off");
    expect(out).toContain("Online client access isn&#x27;t available for Synthetic Studio");
    expect(out).not.toContain("The link expires in 1 hour");
    expect(out).not.toContain("Enter the email");
    expect(out).not.toContain("one-time link");
    expect(out).not.toContain("Sign in to your");
    expect(out).not.toMatch(/<form/);
  });
  it("an unknown studio slug looks like the default page (no studio probing)", async () => {
    const out = await render(null, "nope");
    expect(out).not.toContain("portal-login-off");
    expect(out).toContain("Sign in to your secure portal");
  });
});
