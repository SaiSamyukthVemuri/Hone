import { describe, expect, it } from "vitest";
import { renderSystemEmail, SYSTEM_EMAIL_KEYS } from "@/lib/email/render/system";
import { TEMPLATE_KEYS } from "@/lib/email/render/registry";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { buildWelcomeEmail } from "@/lib/email/templates/welcome";

const invite = { inviteeEmail: "avery@example.com", inviteeDisplayName: "Avery", studioName: "Northside Electrolysis", inviterName: "Jordan" };
const welcome = { ownerDisplayName: null, ownerEmail: "owner@example.com", studioName: "Northside Electrolysis", bookingUrl: "https://hone.care/book/northside" };

describe("Hone-owned system emails: Hone's wording, Hone's central design", () => {
  it("are never studio-editable templates", () => {
    for (const k of SYSTEM_EMAIL_KEYS) expect(TEMPLATE_KEYS as readonly string[]).not.toContain(k);
  });

  it("keep the existing subject and plain text byte for byte", () => {
    for (const i of [invite, { ...invite, inviteeDisplayName: null }]) {
      const built = buildInvitationEmail(i);
      const r = renderSystemEmail("team_invitation", i);
      expect(r.subject).toBe(built.subject);
      expect(r.text).toBe(built.text);
    }
    for (const w of [welcome, { ...welcome, bookingUrl: "" }]) {
      const built = buildWelcomeEmail(w);
      const r = renderSystemEmail("studio_welcome", w);
      expect(r.subject).toBe(built.subject);
      expect(r.text).toBe(built.text);
    }
  });

  it("the new design carries the same wording and the sign-in link", () => {
    const r = renderSystemEmail("team_invitation", invite);
    expect(r.html).toContain("Jordan invited you to join Northside Electrolysis on Hone, the charting tool for electrolysis and laser practitioners.");
    expect(r.html).toContain('href="https://hone.care/login"');
    const w = renderSystemEmail("studio_welcome", welcome);
    expect(w.html).toContain("Sign in with this email address to join your studio.");
    expect(w.html).toContain('href="https://hone.care/book/northside"');
    expect(renderSystemEmail("studio_welcome", { ...welcome, bookingUrl: "javascript:alert(1)" }).html).not.toContain("javascript:");
  });

  it("escapes names, and marks a test render TEST", () => {
    const r = renderSystemEmail("team_invitation", { ...invite, inviterName: "<script>x</script>" }, { test: true });
    expect(r.html).not.toContain("<script>x</script>");
    expect(r.subject.startsWith("[TEST] ")).toBe(true);
    expect(r.text.startsWith("TEST EMAIL.")).toBe(true);
  });
});
