import { describe, expect, it } from "vitest";
import { resolveTheme } from "@/lib/email/render/designs";
import { LOCKED_TEMPLATE_KEYS, renderLockedEmail } from "@/lib/email/render/locked";
import { TEMPLATE_KEYS } from "@/lib/email/render/registry";
import { buildPortalMagicLinkEmail } from "@/lib/email/templates/portal-magic-link";
import { buildWaitlistRecipientProofEmail } from "@/lib/email/templates/waitlist-recipient-proof";

const studio = { name: "Northside Electrolysis", phone: null, email: "hello@northside.example", website: null, address: null };
const plain = resolveTheme({ studioName: studio.name });
const branded = resolveTheme({ studioName: studio.name, global: { designKey: "botanical", primaryColor: "#7A3E9D", displayName: "Northside" } });
const LINK = "https://example.com/portal/verify/abc123";

function main(html: string): string {
  const m = html.match(/<td class="hone-main"[^>]*>([\s\S]*?)<\/td><\/tr>\n<tr><td class="hone-footer/);
  if (!m) throw new Error("no main block");
  let out = m[1];
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out.replace(/<[^>]*>/g, " ");
  }
  return out.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
}

describe("locked emails: Hone's wording, the studio's frame", () => {
  it("are never editable templates", () => {
    for (const k of LOCKED_TEMPLATE_KEYS) expect(TEMPLATE_KEYS as readonly string[]).not.toContain(k);
  });

  it.each([
    { studioName: "Northside Electrolysis", code: "482913", windowMinutes: 10, action: "book" as const },
    { studioName: "  ", code: " 000111 ", windowMinutes: 1, action: "decline" as const },
  ])("waitlist code: subject and text are the existing builder's, byte for byte (%o)", (input) => {
    const built = buildWaitlistRecipientProofEmail(input);
    for (const theme of [plain, branded]) {
      const r = renderLockedEmail("waitlist_recipient_proof", input, { theme, studio });
      expect(r.subject).toBe(built.subject);
      expect(r.text).toBe(built.text);
    }
  });

  it("portal sign-in: subject and text are the existing builder's, byte for byte", () => {
    const input = { studioName: "Northside Electrolysis", magicLink: LINK };
    const built = buildPortalMagicLinkEmail(input);
    for (const theme of [plain, branded]) {
      const r = renderLockedEmail("portal_sign_in", input, { theme, studio });
      expect(r.subject).toBe(built.subject);
      expect(r.text).toBe(built.text);
    }
  });

  it("branding changes the frame only: the email's own wording is the same under every design", () => {
    const proof = { studioName: "Northside Electrolysis", code: "482913", windowMinutes: 10, action: "book" as const };
    const a = renderLockedEmail("waitlist_recipient_proof", proof, { theme: plain, studio });
    const b = renderLockedEmail("waitlist_recipient_proof", proof, { theme: branded, studio });
    expect(main(a.html)).toBe(main(b.html));
    expect(a.html).not.toBe(b.html);
    expect(main(a.html)).toContain("Enter this code on the page you already have open to book your consultation with Northside Electrolysis.");
    expect(main(a.html)).toContain("The code expires in 10 minutes and can be used once.");
    const s1 = renderLockedEmail("portal_sign_in", { studioName: studio.name, magicLink: LINK }, { theme: plain, studio });
    const s2 = renderLockedEmail("portal_sign_in", { studioName: studio.name, magicLink: LINK }, { theme: branded, studio });
    expect(main(s1.html)).toBe(main(s2.html));
    expect(main(s1.html)).toContain("This link expires in 1 hour. If you did not request this, you can ignore this email.");
    expect(s1.html).toContain(`href="${LINK}"`);
  });

  it("escapes the studio name and code, and refuses an unsafe sign-in link", () => {
    const r = renderLockedEmail("waitlist_recipient_proof", { studioName: "<b>x</b>", code: "<i>1</i>", windowMinutes: 5, action: "book" }, { theme: plain, studio });
    expect(r.html).not.toContain("<b>x</b>");
    expect(r.html).not.toContain("<i>1</i>");
    expect(() => renderLockedEmail("portal_sign_in", { studioName: "S", magicLink: "javascript:alert(1)" }, { theme: plain, studio })).toThrow();
  });

  it("a test render is marked TEST in subject, body and text", () => {
    const r = renderLockedEmail("portal_sign_in", { studioName: studio.name, magicLink: LINK }, { theme: plain, studio, test: true });
    expect(r.subject.startsWith("[TEST] ")).toBe(true);
    expect(r.text.startsWith("TEST EMAIL.")).toBe(true);
    expect(r.html).toContain("TEST EMAIL.");
  });
});
