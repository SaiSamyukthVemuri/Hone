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
  it("never link to a bare /portal from a token or booking page, which opens whatever session the browser holds", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const path = await import("node:path");
    const offenders = ["app/manage/[token]", "app/cancel/[token]", "app/reschedule/[token]", "app/book/[slug]/visit", "app/book/[slug]/visit/finish", "components/booking"].flatMap((dir) =>
      readdirSync(path.resolve(__dirname, "../../..", dir))
        .filter((file) => file.endsWith(".tsx") || file.endsWith(".ts"))
        .filter((file) => /["'`]\/portal(["'`]|\?(?!studio=))/.test(readFileSync(path.resolve(__dirname, "../../..", dir, file), "utf8")))
        .map((file) => `${dir}/${file}`),
    );
    expect(offenders).toEqual([]);
  });
});
