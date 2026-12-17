import { describe, expect, it } from "vitest";
import { resolveTheme } from "@/lib/email/render/designs";
import { renderEmail } from "@/lib/email/render/render";
import { TEMPLATES } from "@/lib/email/render/registry";
import { sampleScenario } from "@/lib/email/render/sample-data";
import type { EmailData } from "@/lib/email/render/types";

const NOW = new Date("2026-12-17T15:00:00Z");
const INTAKE = "https://app.example.test/intake/tok_SYNTH";
const PORTAL = "https://app.example.test/portal/login?studio=north";

function data(over: Partial<EmailData>): EmailData {
  const base = sampleScenario("default", NOW).data;
  return { ...base, intakeOutstanding: false, consentForms: null, ...over, actions: { ...base.actions, openPortal: PORTAL, ...over.actions } };
}

function reminder(d: EmailData) {
  return renderEmail({
    content: TEMPLATES.appointment_reminder.defaultContent(),
    data: d,
    theme: resolveTheme({ studioName: d.studio.name, global: {} }),
    now: NOW,
  });
}

const FORMS = [
  { title: "Treatment consent", updated: true },
  { title: "Photo <release>", updated: false },
];

describe("the reminder's outstanding-forms block lists consent forms to sign", () => {
  it("is absent when there is neither an intake nor a consent form outstanding", () => {
    const out = reminder(data({}));
    expect(out.text).not.toMatch(/Forms to complete/i);
    expect(out.text).not.toContain("Consent forms to sign");
  });

  it("keeps today's intake-only block unchanged when no consent form is outstanding", () => {
    const withNull = reminder(data({ intakeOutstanding: true, actions: { completeIntake: INTAKE } }));
    const withEmpty = reminder(data({ intakeOutstanding: true, actions: { completeIntake: INTAKE }, consentForms: { link: "intake", forms: [] } }));
    expect(withEmpty).toEqual(withNull);
    expect(withNull.text).toMatch(/Forms to complete/i);
    expect(withNull.text).not.toContain("Consent forms to sign");
  });

  it("lists consent titles with the intake button when the intake presents them", () => {
    const out = reminder(data({ intakeOutstanding: true, actions: { completeIntake: INTAKE }, consentForms: { link: "intake", forms: FORMS } }));
    expect(out.text).toContain("Consent forms to sign");
    expect(out.text).toContain("Treatment consent (updated since you signed)");
    expect(out.text).toContain("Photo <release>");
    expect(out.html).toContain("Photo &lt;release&gt;");
    expect(out.html).not.toContain("Photo <release>");
    expect(out.html).toContain(`href="${INTAKE}"`);
  });

  it("shows the block for consent alone, linking the portal", () => {
    const out = reminder(data({ consentForms: { link: "portal", forms: [{ title: "Policy", updated: false }] } }));
    expect(out.text).toMatch(/Forms to complete/i);
    expect(out.text).toContain("Policy");
    expect(out.html).toContain(`href="${PORTAL.replace(/&/g, "&amp;")}"`);
    expect(out.text).toContain(PORTAL);
  });

  it("adds a portal line under the intake button when the consent forms are signed in the portal", () => {
    const out = reminder(data({ intakeOutstanding: true, actions: { completeIntake: INTAKE }, consentForms: { link: "portal", forms: [{ title: "Policy", updated: false }] } }));
    expect(out.html).toContain(`href="${INTAKE}"`);
    expect(out.text).toContain(PORTAL);
  });

  it("drops the consent list when its link is missing or unsafe, and never sends a client nowhere", () => {
    const noPortal = data({ consentForms: { link: "portal", forms: [{ title: "Policy", updated: false }] } });
    noPortal.actions = { ...noPortal.actions, openPortal: undefined };
    expect(reminder(noPortal).text).not.toContain("Policy");
    const unsafe = data({ consentForms: { link: "portal", forms: [{ title: "Policy", updated: false }] }, actions: { openPortal: "javascript:alert(1)" } });
    expect(reminder(unsafe).text).not.toContain("Policy");
  });

  it("has a sample with consent forms for the editor preview", () => {
    const multi = sampleScenario("multi", NOW).data;
    expect(multi.consentForms?.forms.length).toBeGreaterThan(0);
  });
});
