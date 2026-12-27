import { describe, expect, it } from "vitest";
import { decidePortalAccess, portalLinkForAppointment, portalStudioPath, type PortalOwner } from "@/lib/portal/return-link";
import type { PortalSessionState } from "@/lib/portal/session";
import { TOKEN_ROUTE_PREFIXES, canonicalizeTokenPaths } from "@/lib/security/token-routes";

const owner: PortalOwner = { studioId: "studio-y", clientId: "client-b", studioSlug: "studio-y" };

function active(studioId: string, clientId: string): PortalSessionState {
  return { kind: "active", session: { id: "s", studioId, clientId, expiresAt: "2099-01-01T00:00:00Z" } };
}

describe("decidePortalAccess, checked when the link is opened", () => {
  it("renders only for the appointment's own client in its own studio", () => {
    expect(decidePortalAccess(active("studio-y", "client-b"), owner)).toEqual({ kind: "render" });
  });

  it("asks to switch for a session from another studio or another client of the same studio", () => {
    expect(decidePortalAccess(active("studio-x", "client-a"), owner)).toEqual({ kind: "switch" });
    expect(decidePortalAccess(active("studio-y", "client-a"), owner)).toEqual({ kind: "switch" });
  });

  it("asks to switch, never renders, when the link's owner is unknown or the session cannot be checked", () => {
    expect(decidePortalAccess(active("studio-y", "client-b"), null)).toEqual({ kind: "switch" });
    expect(decidePortalAccess({ kind: "unavailable" }, owner)).toEqual({ kind: "switch" });
    expect(decidePortalAccess({ kind: "disabled", studioName: null }, owner)).toEqual({ kind: "switch" });
  });

  it("sends a signed-out visitor to sign in", () => {
    expect(decidePortalAccess({ kind: "none" }, owner)).toEqual({ kind: "sign_in" });
  });
});

describe("portalLinkForAppointment", () => {
  it("carries the appointment token, never a client or studio id", () => {
    expect(portalLinkForAppointment("a.b+c", true)).toBe("/manage/a.b%2Bc/portal");
  });

  it("offers no link when the studio's portal is off", () => {
    expect(portalLinkForAppointment("a.b", false)).toBeNull();
  });
});

describe("the portal link carries its appointment token only inside a token route", () => {
  const link = portalLinkForAppointment("tok.en-secret", true) ?? "";

  it("lives under a registered token route, so it gets Referrer-Policy: no-referrer and noindex", () => {
    expect(TOKEN_ROUTE_PREFIXES.some((prefix) => link.startsWith(`${prefix}/`))).toBe(true);
  });

  it("is fully redacted by the shared token-path scrubber, query string included", () => {
    expect(canonicalizeTokenPaths(`https://hone.test${link}`)).not.toContain("tok.en-secret");
  });

  it("never puts the token on /portal or /portal/login", () => {
    expect(link).not.toMatch(/^\/portal(\/login)?(\?|$)/);
  });
});

describe("opening a named portal view through the token link", () => {
  it("carries only the appointments view, after the token route", () => {
    expect(portalLinkForAppointment("tok.en-secret", true, "appointments")).toBe("/manage/tok.en-secret/portal?view=appointments");
    expect(portalLinkForAppointment("tok.en-secret", false, "appointments")).toBeNull();
    expect(canonicalizeTokenPaths("https://hone.test/manage/tok.en-secret/portal?view=appointments")).not.toContain("tok.en-secret");
  });

  it("forwards a known view to the studio's portal and drops anything else", () => {
    expect(portalStudioPath("studio-y", "appointments")).toBe("/portal?studio=studio-y&view=appointments");
    expect(portalStudioPath("studio-y", "https://elsewhere.test")).toBe("/portal?studio=studio-y");
    expect(portalStudioPath("studio y", undefined)).toBe("/portal?studio=studio%20y");
  });
});

describe("appointment and booking pages", () => {
  const directPortal = (text: string) => /["'`][/]portal(?:["'`?#]|[/](?=["'`?#]))/.test(text);

  it.each(['"/portal"', "'/portal?studio=s'", "`/portal?view=appointments`", '"/portal#cards"', '"/portal/"'])(
    "detects direct entry %s even with a studio query", (value) => expect(directPortal(value)).toBe(true),
  );

  it("keeps sign-in and the appointment-bound link available", () => {
    expect(directPortal('"/portal/login?studio=s"')).toBe(false);
    expect(directPortal('"/manage/token/portal"')).toBe(false);
  });

  it("scans nested pages, allowing only the three existing signed-in booking links", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const path = await import("node:path");
    const roots = ["app/manage/[token]", "app/cancel/[token]", "app/reschedule/[token]", "app/book/[slug]/visit", "components/booking"];
    const files = roots.flatMap(dir => readdirSync(path.resolve(__dirname, "../../..", dir), { recursive: true, encoding: "utf8" })
      .filter(file => /[.]tsx?$/.test(file))
      .map(file => dir + "/" + file.replaceAll("\\", "/")));
    expect(files).toContain("app/manage/[token]/portal/page.tsx");

    // Only existing session navigation can open a studio directly. Appointment links always require a token.
    const sessionLinks = new Map([
      ["app/book/[slug]/visit/VisitShell.tsx", 'href={`/portal?studio=${encodeURIComponent(studioSlug)}`}'],
      ["app/book/[slug]/visit/finish/page.tsx", 'href={`/portal?studio=${encodeURIComponent(slug)}&view=payments#portal-payment`}'],
      ["components/booking/BookingConfirmed.tsx", 'href={`/portal?studio=${encodeURIComponent(portal.studioSlug)}`}'],
    ]);
    const offenders = files.filter(file => {
      const text = readFileSync(path.resolve(__dirname, "../../..", file), "utf8");
      const sessionLink = sessionLinks.get(file);
      return directPortal(sessionLink ? text.replace(sessionLink, "") : text);
    });
    expect(offenders).toEqual([]);
  });
});
