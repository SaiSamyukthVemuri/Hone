import { describe, expect, it } from "vitest";
import { renderSystemEmail, SYSTEM_EMAIL_KEYS } from "@/lib/email/render/system";
import { TEMPLATE_KEYS } from "@/lib/email/render/registry";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";

const invite = { inviteeEmail: "avery@example.com", inviteeDisplayName: "Avery", studioName: "Northside Electrolysis", inviterName: "Jordan", signInUrl: "https://app.example.test/login" };

describe("Hone-owned system emails: Hone's wording, Hone's central design", () => {
  it("leave the studio welcome email to its own builder", () => {
    expect(SYSTEM_EMAIL_KEYS as readonly string[]).not.toContain("studio_welcome");
  });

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
  });

  it("the new design carries the same wording and the sign-in link", () => {
    const r = renderSystemEmail("team_invitation", invite);
    expect(r.html).toContain("Jordan invited you to join Northside Electrolysis on Hone, the charting tool for electrolysis and laser practitioners.");
    expect(r.html).toContain("sign in with avery@example.com and accept the invitation to join Northside Electrolysis.");
    expect(r.html).toContain('href="https://app.example.test/login"');
  });

  it("escapes names, and marks a test render TEST", () => {
    const r = renderSystemEmail("team_invitation", { ...invite, inviterName: "<script>x</script>" }, { test: true });
    expect(r.html).not.toContain("<script>x</script>");
    expect(r.subject.startsWith("[TEST] ")).toBe(true);
    expect(r.text.startsWith("TEST EMAIL.")).toBe(true);
  });
});
