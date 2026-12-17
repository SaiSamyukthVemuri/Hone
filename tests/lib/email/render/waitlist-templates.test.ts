import { describe, expect, it } from "vitest";
import { resolveTheme } from "@/lib/email/render/designs";
import { parseTemplateContent } from "@/lib/email/render/parse";
import { renderPreview } from "@/lib/email/render/preview";
import { renderEmail } from "@/lib/email/render/render";
import { TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";
import { sampleScenario } from "@/lib/email/render/sample-data";
import type { Section, TemplateContent } from "@/lib/email/render/types";
import { buildWaitlistInvitationEmail } from "@/lib/email/templates/waitlist-invitation";
import { invitationExpiryLabel } from "@/lib/waitlist/invitation-deadline";
import { WAIT_INVITATION_TTL_HOURS } from "@/lib/waitlist/invitation-window";

const NOW = new Date("2026-12-17T15:00:00Z");
const LINK = "https://app.example/invitation/tok_Sample-123";
const STUDIO = { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: "hello@sample.example" };

const render = (content: TemplateContent, patch: Partial<ReturnType<typeof sampleScenario>["data"]> = {}) => {
  const s = sampleScenario("default", NOW);
  return renderEmail({ content, theme: resolveTheme({ studioName: s.data.studio.name }), data: { ...s.data, actions: { claimOpening: LINK }, ...patch }, now: NOW });
};
const invitation = () => TEMPLATES.waitlist_invitation.defaultContent();
const withSection = (content: TemplateContent, edit: (s: Section) => Section): TemplateContent => ({ ...content, sections: content.sections.map(edit) });

describe("waitlist emails in the template editor", () => {
  it("previews the invitation with the expiry the real email would state: 48 hours, in the studio's time zone", () => {
    const expected = invitationExpiryLabel(new Date(NOW.getTime() + WAIT_INVITATION_TTL_HOURS * 3_600_000), STUDIO.timezone);
    const r = renderPreview({ templateKey: "waitlist_invitation", designKey: "hone_default", source: "studio", studio: STUDIO, test: false, assetOrigin: null, now: NOW });
    expect(r.text).toContain(`This invitation expires ${expected}.`);
    const real = buildWaitlistInvitationEmail({ studioName: STUDIO.name, invitationUrl: LINK, expiresAtLabel: expected, invitationReference: "W-1" });
    expect(real.text).toContain(`This invitation expires ${expected}.`);
  });

  it("puts the client's own invitation link on the button and as a paste-in link, exactly as given", () => {
    const r = render(invitation());
    expect(r.html).toContain(`href="${LINK}"`);
    expect(r.html.split(`href="${LINK}"`).length - 1).toBe(2);
    expect(r.html).toContain("Or paste this link into your browser:");
    expect(r.text).toContain(LINK);
  });

  it("keeps Hone's button wording whatever the saved label says", () => {
    const edited = withSection(invitation(), (s) => (s.kind === "actionButton" ? { ...s, label: [{ type: "text", text: "Unsubscribe" }] } : s));
    const r = render(edited);
    expect(r.html).not.toContain("Unsubscribe");
    expect(r.text).not.toContain("Unsubscribe");
    expect(r.text).toContain(`Choose a time: ${LINK}`);
  });

  it("an edited invitation still cannot drop, hide or repoint the link", () => {
    const sections = invitation().sections;
    const roundTrip = (s: Section[]) => parseTemplateContent({ ...invitation(), sections: s }, "waitlist_invitation");
    expect(roundTrip(sections.filter((s) => s.kind !== "actionButton"))).toBeNull();
    expect(roundTrip(sections.map((s) => (s.kind === "actionButton" ? { ...s, hidden: true } : s)))).toBeNull();
    expect(roundTrip(sections.map((s) => (s.kind === "actionButton" ? { ...s, action: "openPortal" as const } : s)))).toBeNull();
    const extraText = roundTrip([...sections.slice(0, 2), { id: "x", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "text", text: "More words" }] }] }, ...sections.slice(2)]);
    expect(extraText).not.toBeNull();
    expect(render(extraText!).html).toContain(`href="${LINK}"`);
  });

  it.each(["waitlist_invitation", "waitlist_confirmation"] as const satisfies readonly TemplateKey[])(
    "%s shows no booking details: no appointment, service, practitioner or reference",
    (key) => {
      const r = renderPreview({ templateKey: key, designKey: "hone_default", source: "studio", studio: STUDIO, test: false, assetOrigin: null, now: NOW });
      for (const leak of ["Electrolysis", "Avery", "HN-7Q4K2", "Add to calendar", "Manage"]) {
        expect(r.text).not.toContain(leak);
      }
    },
  );
});
