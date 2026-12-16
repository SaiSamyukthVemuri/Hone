import { describe, expect, it } from "vitest";
import { decidePortalAccess, portalLinkForAppointment, type PortalOwner } from "@/lib/portal/return-link";
import type { PortalSessionState } from "@/lib/portal/session";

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
    expect(portalLinkForAppointment("a.b+c", true)).toBe("/portal?for=a.b%2Bc");
  });

  it("offers no link when the studio's portal is off", () => {
    expect(portalLinkForAppointment("a.b", false)).toBeNull();
  });
});

describe("appointment-link pages", () => {
  it("never link to a bare /portal, which opens whatever session the browser holds", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const path = await import("node:path");
    const offenders = ["app/manage/[token]", "app/cancel/[token]", "app/reschedule/[token]"].flatMap((dir) =>
      readdirSync(path.resolve(__dirname, "../../..", dir))
        .filter((file) => file.endsWith(".tsx") || file.endsWith(".ts"))
        .filter((file) => /["'`]\/portal(["'`]|\?(?!(studio|for)=))/.test(readFileSync(path.resolve(__dirname, "../../..", dir, file), "utf8")))
        .map((file) => `${dir}/${file}`),
    );
    expect(offenders).toEqual([]);
  });
});
