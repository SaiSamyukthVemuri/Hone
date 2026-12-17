// HON-311: the four new client emails are registered in the editor, each with a sample render, only protected links,
// and a visible "not sent yet" mark. Their template_key strings are the ones the senders already use.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPreview } from "@/lib/email/render/preview";
import { TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";

const studio = { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: "hello@sample.example" };
const NOW = new Date("2026-12-17T15:00:00Z");
const KEYS = ["client_cancel_confirmation", "refund_confirmation", "waitlist_invitation_reminder", "waitlist_invitation_withdrawn"] as const satisfies readonly TemplateKey[];
const render = (templateKey: TemplateKey) => renderPreview({ templateKey, designKey: "hone_default", source: "studio", studio, test: false, assetOrigin: null, now: NOW });
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

describe("HON-311 templates in the editor", () => {
  it.each(KEYS)("%s is optional, marked not sent yet, and says so in its description", (k) => {
    expect(TEMPLATES[k].notSentYet).toBe(true);
    expect(TEMPLATES[k].requirement).toBe("optional");
    expect(TEMPLATES[k].description).toContain("Hone doesn't send it yet");
  });


  it.each(KEYS)("%s renders from the sample scenario with a subject naming the studio", (k) => {
    const r = render(k);
    expect(r.subject).toContain("Sample Studio");
    expect(r.text.length).toBeGreaterThan(40);
  });

  it("the refund sample shows the partial amount and the original payment, with currency", () => {
    const r = render("refund_confirmation");
    expect(r.text).toContain("refunded $30.00 CAD of your $90.00 CAD payment");
  });

  it("the cancellation confirmation's only links are the protected book-again and preference links", () => {
    expect(TEMPLATES.client_cancel_confirmation.actions).toEqual(["bookAgain", "managePreferences"]);
    const r = render("client_cancel_confirmation");
    expect(r.html).toContain("Book a new appointment");
    expect(r.html).not.toContain("Manage appointment");
    for (const h of hrefs(r.html)) expect(h).toMatch(/^(https:|mailto:|tel:)/);
  });

  it("the waitlist reminder and withdrawn notice carry no action link at all", () => {
    for (const k of ["waitlist_invitation_reminder", "waitlist_invitation_withdrawn"] as const) {
      expect(TEMPLATES[k].actions).toEqual([]);
      const r = render(k);
      expect(r.html).not.toContain("Choose a time");
      expect(r.text).not.toMatch(/\/invitation\/|token/i);
    }
    expect(render("waitlist_invitation_reminder").text).toContain("this reminder does not include the link");
  });

  it("the picker labels them not sent yet, and lists the Payments group", () => {
    const picker = readFileSync("app/(app)/settings/messages/email-templates/TemplatePicker.tsx", "utf8");
    expect(picker).toContain('"Payments"');
    expect(picker).toContain("(not sent yet)");
  });
});
