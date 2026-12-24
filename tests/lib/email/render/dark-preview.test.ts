import { describe, expect, it } from "vitest";
import { darkPreviewHtml } from "@/lib/email/render/dark-preview";
import { renderPreview } from "@/lib/email/render/preview";
import { qaSamplesEnabled } from "@/lib/email/render/test-send";

const studio = { name: "Northside Electrolysis", timezone: "America/Toronto", address: null, contactEmail: null };
const email = renderPreview({ templateKey: "appointment_reminder", designKey: "hone_default", source: "studio", studio, test: false, assetOrigin: null });

describe("email dark mode", () => {
  it("the email carries its own dark rules for Apple Mail and iOS (prefers-color-scheme) and Outlook.com (data-ogsc, data-ogsb)", () => {
    expect(email.html).toContain('<meta name="color-scheme" content="light dark" />');
    expect(email.html).toContain("@media (prefers-color-scheme: dark)");
    expect(email.html).toContain("[data-ogsc] .hone-card p");
    expect(email.html).toContain("[data-ogsb] .hone-card");
  });
  it("the dark preview applies exactly the email's own dark rules, nothing invented", () => {
    const dark = darkPreviewHtml(email.html);
    expect(dark).not.toContain("prefers-color-scheme");
    expect(dark.replace("@media all", "@media (prefers-color-scheme: dark)")).toBe(email.html);
  });
  it("the sender name is the studio name delivery uses, even when the design shows another name", () => {
    expect(email.senderName).toBe("Northside Electrolysis");
    const branded = renderPreview({ templateKey: "appointment_reminder", designKey: "hone_default", source: "studio", studio, test: false, assetOrigin: null, branding: { displayName: "Northside" } });
    expect(branded.senderName).toBe("Northside Electrolysis");
    expect(branded.html).toContain(">Northside</span>");
  });
  it("sample studios are QA-only: on with Kappa acceptance, never on hone.care, off by default", () => {
    expect(qaSamplesEnabled("https://staging.example", { KAPPA_OWNER_ACCEPTANCE: "true" })).toBe(true);
    expect(qaSamplesEnabled("https://hone.care", { KAPPA_OWNER_ACCEPTANCE: "true" })).toBe(false);
    expect(qaSamplesEnabled("https://staging.example", {})).toBe(false);
  });
});
