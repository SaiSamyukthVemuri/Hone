import { describe, expect, it } from "vitest";
import { resolvePortalReturn, type PortalReturnTarget } from "@/lib/portal/return-link";
import type { PortalSessionState } from "@/lib/portal/session";

const target: PortalReturnTarget = {
  studioId: "studio-y",
  clientId: "client-b",
  studioSlug: "studio y",
  portalEnabled: true,
};

function active(studioId: string, clientId: string): PortalSessionState {
  return { kind: "active", session: { id: "s", studioId, clientId, expiresAt: "2099-01-01T00:00:00Z" } };
}

describe("resolvePortalReturn", () => {
  it("opens the portal only for this appointment's own client in its own studio", () => {
    expect(resolvePortalReturn(active("studio-y", "client-b"), target)).toEqual({
      kind: "open",
      href: "/portal?studio=studio%20y",
    });
  });

  it("asks to switch when the session belongs to another studio", () => {
    expect(resolvePortalReturn(active("studio-x", "client-a"), target)).toEqual({
      kind: "switch",
      href: "/portal?studio=studio%20y&switch=1",
    });
  });

  it("asks to switch when the session is another client of the same studio", () => {
    expect(resolvePortalReturn(active("studio-y", "client-a"), target).kind).toBe("switch");
  });

  it("asks to switch, never opens, when the session cannot be checked or its portal is off", () => {
    expect(resolvePortalReturn({ kind: "unavailable" }, target).kind).toBe("switch");
    expect(resolvePortalReturn({ kind: "disabled", studioName: null }, target).kind).toBe("switch");
  });

  it("sends a signed-out visitor to this studio's sign-in", () => {
    expect(resolvePortalReturn({ kind: "none" }, target)).toEqual({
      kind: "sign_in",
      href: "/portal/login?studio=studio%20y",
    });
  });

  it("offers no portal link when the studio's portal is off or has no slug", () => {
    expect(resolvePortalReturn(active("studio-y", "client-b"), { ...target, portalEnabled: false })).toEqual({ kind: "none" });
    expect(resolvePortalReturn({ kind: "none" }, { ...target, studioSlug: null })).toEqual({ kind: "none" });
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
