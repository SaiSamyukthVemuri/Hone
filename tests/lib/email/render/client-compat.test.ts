import { describe, expect, it } from "vitest";
import { DESIGN_KEYS } from "@/lib/email/render/types";
import { resolveTheme } from "@/lib/email/render/designs";
import { LOCKED_TEMPLATE_KEYS, renderLockedEmail } from "@/lib/email/render/locked";
import { PREVIEW_SOURCES, renderPreview } from "@/lib/email/render/preview";
import { TEMPLATE_KEYS } from "@/lib/email/render/registry";
import { renderSystemEmail } from "@/lib/email/render/system";

const NOW = new Date("2026-12-17T15:00:00Z");
const studio = { name: "Sample Studio", timezone: "America/Toronto", address: "1 Example St", contactEmail: "hello@sample.example" };
const facts = { name: "Sample Studio", phone: null, email: "hello@sample.example", website: null, address: null };

function all(): { label: string; html: string; text: string; subject: string }[] {
  const out: { label: string; html: string; text: string; subject: string }[] = [];
  for (const templateKey of TEMPLATE_KEYS)
    for (const designKey of DESIGN_KEYS)
      for (const source of PREVIEW_SOURCES)
        out.push({ label: `${templateKey}/${designKey}/${source}`, ...renderPreview({ templateKey, designKey, source, studio, test: false, assetOrigin: "https://assets.example", now: NOW }) });
  for (const designKey of DESIGN_KEYS) {
    const theme = resolveTheme({ studioName: facts.name, global: { designKey } });
    for (const key of LOCKED_TEMPLATE_KEYS) {
      const input = key === "portal_sign_in"
        ? { studioName: facts.name, magicLink: "https://example.com/portal/verify/sample" }
        : { studioName: facts.name, code: "482913", windowMinutes: 10, action: "book" as const };
      out.push({ label: `${key}/${designKey}`, ...renderLockedEmail(key, input as never, { theme, studio: facts }) });
    }
  }
  out.push({ label: "team_invitation", ...renderSystemEmail("team_invitation", { inviteeEmail: "avery@example.com", inviteeDisplayName: "Avery", studioName: "Sample Studio", inviterName: "Jordan" }) });
  out.push({ label: "studio_welcome", ...renderSystemEmail("studio_welcome", { ownerDisplayName: null, ownerEmail: "owner@example.com", studioName: "Sample Studio", bookingUrl: "https://hone.care/book/sample" }) });
  return out;
}

const EMAILS = all();

describe("every email renders safely in common mail clients", () => {
  it("covers every template, design, sample, locked and Hone-owned email", () => {
    expect(EMAILS.filter((e) => /<img\b/.test(e.html)).length).toBeGreaterThan(0);
    expect(EMAILS.filter((e) => /href="https:\/\//.test(e.html)).length).toBeGreaterThan(EMAILS.length / 2);
    expect(EMAILS.length).toBe(TEMPLATE_KEYS.length * DESIGN_KEYS.length * PREVIEW_SOURCES.length + LOCKED_TEMPLATE_KEYS.length * DESIGN_KEYS.length + 2);
  });

  it.each(EMAILS.map((e) => [e.label, e] as const))("%s", (_label, e) => {
    expect(Buffer.byteLength(e.html, "utf8")).toBeLessThan(90 * 1024);
    expect(e.html.startsWith("<!doctype html>")).toBe(true);
    expect(e.html).toContain('<meta name="color-scheme" content="light dark" />');
    expect(e.html).toContain('role="presentation"');
    expect(e.html).not.toMatch(/<(script|form|iframe|object|embed|video|audio|link)\b/i);
    expect(e.html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(e.html).not.toMatch(/(display\s*:\s*(flex|grid)|position\s*:\s*(absolute|fixed)|var\(--)/i);
    for (const [, href] of e.html.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(/^(https:\/\/|mailto:|tel:)/);
    for (const [img] of e.html.matchAll(/<img\b[^>]*>/g)) {
      expect(img).toMatch(/\salt="[^"]*"/);
      expect(img).toMatch(/\ssrc="https:\/\//);
    }
    expect(e.subject).not.toMatch(/[\r\n]/);
    expect(e.subject.length).toBeLessThanOrEqual(120);
    expect(e.text.trim().length).toBeGreaterThan(0);
  });
});
