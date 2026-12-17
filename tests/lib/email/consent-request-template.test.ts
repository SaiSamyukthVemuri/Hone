import { describe, expect, it } from "vitest";
import { buildConsentRequestEmail, type ConsentRequestEmailInput } from "@/lib/email/templates/consent-request";

const base: ConsentRequestEmailInput = {
  studioName: "Fern & Field Electrolysis",
  forms: [
    { title: "Treatment consent", updated: false },
    { title: "Photo <consent>", updated: true },
  ],
  appointmentDateLabel: "Friday, December 18",
  actionUrl: "https://app.example.test/intake/tok_SYNTH",
  action: "intake",
  studioContactEmail: "desk@fern.example",
  reference: "K3M9QX",
};

describe("consent request email", () => {
  it("keeps the studio, the forms and the date out of the subject", () => {
    const { subject } = buildConsentRequestEmail(base);
    expect(subject).toBe("Consent forms to sign · Ref K3M9QX");
    expect(subject).not.toMatch(/Fern|Treatment|Photo|Friday|December/);
  });

  it("lists each form title in both bodies, escaped in HTML", () => {
    const { html, text } = buildConsentRequestEmail(base);
    expect(text).toContain("Treatment consent");
    expect(text).toContain("Photo <consent>");
    expect(html).toContain("Treatment consent");
    expect(html).toContain("Photo &lt;consent&gt;");
    expect(html).not.toContain("Photo <consent>");
  });

  it("marks an updated form and explains that it changed since the client signed", () => {
    const { html, text } = buildConsentRequestEmail(base);
    expect(text).toMatch(/Photo <consent> \(updated since you signed\)/);
    expect(text).toMatch(/updated .* since you last signed/);
    expect(html).toMatch(/updated since you signed/);
  });

  it("says nothing about an update when every form is simply unsigned", () => {
    const { html, text } = buildConsentRequestEmail({ ...base, forms: [{ title: "Treatment consent", updated: false }] });
    expect(text).not.toMatch(/updated/i);
    expect(html).not.toMatch(/updated/i);
  });

  it("offers one button to the link and repeats it in the text part", () => {
    const { html, text } = buildConsentRequestEmail(base);
    expect(html.match(/href="https:\/\/app\.example\.test\/intake\/tok_SYNTH"/g)?.length).toBe(2);
    expect(html).toContain("Sign my forms");
    expect(text).toContain("https://app.example.test/intake/tok_SYNTH");
  });

  it("points to the client portal when the link is the portal", () => {
    const { text } = buildConsentRequestEmail({ ...base, action: "portal", actionUrl: "https://app.example.test/portal/login?studio=fern" });
    expect(text).toMatch(/client portal/);
    expect(text).toContain("https://app.example.test/portal/login?studio=fern");
  });

  it("names the visit date when there is one, and reads fine without it", () => {
    expect(buildConsentRequestEmail(base).text).toContain("Friday, December 18");
    const none = buildConsentRequestEmail({ ...base, appointmentDateLabel: null });
    expect(none.text).not.toContain("Friday");
    expect(none.text).toMatch(/before your next visit/);
  });

  it("tells the client the email itself records no consent", () => {
    const { html, text } = buildConsentRequestEmail(base);
    expect(text).toMatch(/Nothing is signed until you sign each form yourself/);
    expect(html).toMatch(/Nothing is signed until you sign each form yourself/);
  });
});
