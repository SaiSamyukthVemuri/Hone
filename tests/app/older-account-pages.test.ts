import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const S = vi.hoisted(() => ({ manage: null as unknown, intake: null as unknown, invitation: null as unknown }));
vi.mock("@/app/manage/[token]/actions", () => ({ fetchAppointmentForManageAction: async () => S.manage }));
vi.mock("@/lib/intake/load-for-token", () => ({ loadIntakeForToken: async () => S.intake }));
vi.mock("@/app/invitation/[token]/actions", () => ({ loadInvitationAction: async () => S.invitation }));
vi.mock("@/app/invitation/[token]/InvitationContainer", () => ({ InvitationContainer: () => createElement("main", null, "invitation") }));
vi.mock("@/app/intake/[token]/IntakeWizard", () => ({ IntakeWizard: ({ submittedHref }: { submittedHref?: string }) => createElement("form", null, submittedHref ?? "/intake/thank-you") }));
import IntakeThankYouPage from "@/app/intake/thank-you/page";
import IntakePage from "@/app/intake/[token]/page";
import InvitationPage from "@/app/invitation/[token]/page";
import ManagePage from "@/app/manage/[token]/page";

const params = Promise.resolve({ token: "token-1" });
const summary = {
  studioName: "Glow Studio", studioTimezone: "UTC", serviceName: "Visit", startsAt: "2027-02-03T17:00:00Z", cancellationPolicyText: null, noShowPolicyText: null,
  freeConsultationWaitlistOnly: false, cancellationEnabled: true, rescheduleEnabled: true, portalHref: null,
};
// What each page shows, for a studio whose name goes on the pages its texts link to (textingName) and for one on the older account (null).
const PAGES: Record<string, (textingName: string | null) => Promise<ReactElement> | ReactElement> = {
  manage: (textingName) => ((S.manage = { ok: true, summary: { ...summary, textingName } }), ManagePage({ params })),
  "manage-by-the-studio": (textingName) => ((S.manage = { ok: false, code: "manage_disabled", error: "Contact Glow Studio.", textingName }), ManagePage({ params })),
  "manage-unknown-link": () => ((S.manage = { ok: false, error: "No." }), ManagePage({ params })),
  intake: (textingName) => (
    (S.intake = { ok: true, studioName: "Glow Studio", textingName, token: "token-1", questionnaireSnapshot: [], initialStep: 0, initialResponses: {}, initialRevision: 0, alreadySubmitted: false, consentForms: [] }),
    IntakePage({ params })
  ),
  "intake-unknown-link": () => ((S.intake = { ok: false, error: "No." }), IntakePage({ params })),
  "intake-thank-you": (textingName) => IntakeThankYouPage({ searchParams: Promise.resolve(textingName ? { from: "studio" } : {}) }),
  invitation: (textingName) => ((S.invitation = { kind: "x", presentation: { studioName: "Glow Studio", textingName } }), InvitationPage({ params })),
};
const html = async (page: string, textingName: string | null) => renderToStaticMarkup(await PAGES[page](textingName));

describe("pages a text links to, for a studio on the older account", () => {
  // tests/fixtures/older-account-pages: the same props rendered by the page files of production 0066ba594c.
  // The test site's own design of /manage differs from production, so there only the texting parts are compared.
  const redesigned = (page: string) => page.startsWith("manage");
  it.each(Object.keys(PAGES).filter(redesigned))("%s has none of the new texting parts", async (page) => {
    const shown = await html(page, null);
    for (const part of ["studio-link-header", "studio-link-footer", "To stop texts from"]) expect(shown).not.toContain(part);
    expect(shown).toContain("Treatment memory");
  });
  it.each(Object.keys(PAGES).filter((page) => !redesigned(page)))("%s is, byte for byte, the page of production 0066ba594c", async (page) => {
    expect(await html(page, null)).toBe(readFileSync(`tests/fixtures/older-account-pages/${page}.html`, "utf8"));
  });
});

describe("the same pages for a studio on an account of its own", () => {
  it.each(["manage", "manage-by-the-studio", "intake", "invitation"])("%s names the studio and says how to stop its texts", async (page) => {
    const shown = await html(page, "Glow");
    expect(shown).toContain('data-testid="studio-link-header"');
    expect(shown).toContain("To stop texts from Glow, reply STOP to any text from Glow.");
  });
  it.each(["manage", "manage-by-the-studio", "intake", "intake-thank-you"])("%s has the short footer", async (page) => {
    expect(await html(page, "Glow")).toContain('data-testid="studio-link-footer"');
  });
  it("the finished form leads to a thank-you page with the same footer", async () => {
    expect(await html("intake", "Glow")).toContain("/intake/thank-you?from=studio");
  });
});
