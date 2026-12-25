import { describe, expect, it } from "vitest";
import { resolveTheme } from "@/lib/email/render/designs";
import { renderLockedEmail } from "@/lib/email/render/locked";
import { renderEmail } from "@/lib/email/render/render";
import { TEMPLATE_KEYS, TEMPLATES } from "@/lib/email/render/registry";
import { sampleEmailData } from "@/lib/email/render/sample-data";
import type { EmailData } from "@/lib/email/render/types";

const NOW = new Date("2026-12-17T15:00:00Z");
const PORTAL_A = "https://app.example/portal/northside-sample";
const PORTAL_B = "https://app.example/portal/other-sample";
const studio = { name: "Northside Sample", phone: null, email: "hello@northside.example", website: null, address: "1 Example Street" };
const theme = resolveTheme({ studioName: studio.name, global: { designKey: "hone_default" } });

function data(portal: string | null): EmailData {
  const base = sampleEmailData({ now: NOW, tz: "America/Toronto", studio, client: "Jordan", service: "Electrolysis", practitioner: "Avery", minutes: 30, policy: null, preparation: null, intake: true, portal: false });
  const actions = { ...base.actions };
  delete actions.openPortal;
  return { ...base, intakeOutstanding: true, actions: portal ? { ...actions, openPortal: portal } : actions };
}

const portalHrefs = (html: string) => [...html.matchAll(/href="([^"]*\/portal\/[^"]*)"/g)].map((m) => m[1]);
const NON_BOOKING = TEMPLATE_KEYS.filter((k) => TEMPLATES[k].group !== "Booking");

describe("non-booking templates: the portal link is the studio's own, or absent", () => {
  it("covers every non-booking template in the registry", () => {
    expect(NON_BOOKING.length).toBeGreaterThan(0);
  });

  it.each(NON_BOOKING)("%s links only to the portal it was given, and only when it offers the portal", (key) => {
    const def = TEMPLATES[key];
    const html = renderEmail({ content: def.defaultContent(), theme, data: data(PORTAL_A), now: NOW }).html;
    const links = portalHrefs(html);
    if (def.actions.includes("openPortal")) expect(links.length).toBeGreaterThan(0);
    expect(links.every((h) => h === PORTAL_A)).toBe(true);
    expect(html).not.toContain(PORTAL_B);
  });

  it.each(NON_BOOKING)("%s shows no portal link when the client has no portal", (key) => {
    const html = renderEmail({ content: TEMPLATES[key].defaultContent(), theme, data: data(null), now: NOW }).html;
    expect(portalHrefs(html)).toEqual([]);
  });

  it("the locked portal sign-in email links only to the sign-in link it was given", () => {
    const magicLink = `${PORTAL_A}/sign-in?token=sample`;
    const html = renderLockedEmail("portal_sign_in", { studioName: studio.name, magicLink }, { theme, studio }).html;
    expect(portalHrefs(html)).toEqual([magicLink.replaceAll("&", "&amp;")]);
  });

  it("the locked waitlist code email carries no portal link", () => {
    const html = renderLockedEmail("waitlist_recipient_proof", { studioName: studio.name, code: "123456", action: "book", windowMinutes: 15 } as never, { theme, studio }).html;
    expect(portalHrefs(html)).toEqual([]);
  });
});
