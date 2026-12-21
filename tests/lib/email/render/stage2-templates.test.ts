import { describe, expect, it } from "vitest";
import { resolveTheme } from "@/lib/email/render/designs";
import { parseTemplateContent } from "@/lib/email/render/parse";
import { NOTICE_TEXT, renderEmail } from "@/lib/email/render/render";
import { TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";
import { sampleScenario } from "@/lib/email/render/sample-data";
import type { Section } from "@/lib/email/render/types";

const NOW = new Date("2026-12-17T15:00:00Z");
const render = (key: TemplateKey, patch: Partial<ReturnType<typeof sampleScenario>["data"]> = {}) => {
  const s = sampleScenario("default", NOW);
  return renderEmail({ content: TEMPLATES[key].defaultContent(), theme: resolveTheme({ studioName: s.data.studio.name }), data: { ...s.data, ...patch }, now: NOW });
};
const roundTrip = (key: TemplateKey, sections: Section[]) => parseTemplateContent({ ...TEMPLATES[key].defaultContent(), sections }, key);

describe("Stage 2 templates keep their protected parts", () => {
  it("the waitlist opening shows its link, Hone's expiry line, and both protected notices", () => {
    const r = render("waitlist_invitation", { expiresLabel: "on Friday at 5:00 PM", actions: { claimOpening: "https://example.com/claim/x" } });
    expect(r.text).toContain("Choose a time: https://example.com/claim/x");
    expect(r.text).toContain("This invitation expires on Friday at 5:00 PM.");
    expect(r.text).toContain(NOTICE_TEXT.waitlistSecurity(sampleScenario("default", NOW).data));
    expect(r.text).toContain(NOTICE_TEXT.waitlistOptOut(sampleScenario("default", NOW).data));
    expect(render("waitlist_invitation", { expiresLabel: null }).text).toContain("This invitation expires the time stated by the studio.");
  });

  it.each(["waitlist_invitation", "waitlist_confirmation", "intake_reminder", "portal_message"] as const)(
    "%s refuses a removed, hidden or swapped notice or button",
    (key) => {
      const sections = TEMPLATES[key].defaultContent().sections;
      expect(roundTrip(key, sections)).not.toBeNull();
      for (const i of sections.map((s, i) => (s.kind === "notice" || s.kind === "actionButton" || s.kind === "expiry" ? i : -1)).filter((i) => i >= 0)) {
        expect(roundTrip(key, sections.filter((_, j) => j !== i))).toBeNull();
        expect(roundTrip(key, sections.map((s, j) => (j === i ? { ...s, hidden: true } : s)))).toBeNull();
      }
      const swapped = sections.map((s) => (s.kind === "notice" ? { ...s, notice: "portalPrivacy" as const } : s.kind === "actionButton" ? { ...s, action: "openPortal" as const } : s));
      if (key !== "portal_message") expect(roundTrip(key, swapped)).toBeNull();
    },
  );

  it("a portal message email never carries the message: no section or field can hold it", () => {
    const r = render("portal_message", { actions: { openPortal: "https://example.com/portal" } });
    expect(r.text).toContain("For your privacy, the message is only shown inside the portal.");
    expect(TEMPLATES.portal_message.fields.every((k) => k.startsWith("studio.") || k === "client.firstName")).toBe(true);
  });

  it("subjects carry only the studio name, never a client detail", () => {
    for (const key of ["waitlist_invitation", "waitlist_confirmation", "intake_reminder", "intake_request", "portal_message"] as const) {
      const subject = TEMPLATES[key].defaultContent().subject;
      expect(subject.every((n) => n.type === "text" || (n.type === "field" && n.key === "studio.name"))).toBe(true);
      expect(render(key).subject).not.toContain("Jordan");
    }
  });
});
