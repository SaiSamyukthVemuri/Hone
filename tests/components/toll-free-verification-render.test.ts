import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  startTollFreeVerificationAction: async () => ({ ok: false, message: "x" }),
  refreshTollFreeVerificationAction: async () => ({ ok: false }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { TollFreeVerification } = await import("@/app/(app)/settings/integrations/text-messaging/TollFreeVerification");

const html = (canSubmit: boolean) => renderToStaticMarkup(createElement(TollFreeVerification, { canSubmit }) as ReactNode);

describe("the toll-free verification step on the texting page", () => {
  it("offers both pathways, sole proprietor and registered business, and no Twilio account", () => {
    const h = html(true);
    expect(h).toContain("I work for myself (sole proprietor)");
    expect(h).toContain("My studio is a registered business");
    expect(h).toContain("You do not need to open an account anywhere else.");
    expect(h).toContain("Open the verification form");
    expect(h).toContain("Check the carrier&#x27;s answer now");
  });
  it("the pathway question says why it is asked, and that Hone pays (Sam, 16 Dec)", () => {
    const h = html(true);
    expect(h).toContain("Why we ask: carriers check a sole proprietor and a registered business differently");
    expect(h).toContain("Hone pays for the number and its verification");
  });
  it("while the carrier is reviewing, it offers only the status check", () => {
    const h = html(false);
    expect(h).not.toContain("Open the verification form");
    expect(h).toContain("Check the carrier&#x27;s answer now");
  });
  it("the page shows it only for a toll-free number waiting for, or failing, verification, and only when provisioning is on", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    const { tollFreeVerificationOpen } = await import("@/lib/sms/toll-free-verification-open");
    expect(page).toMatch(/tollFree !== null &&\s+pickerProviderKind\(process.env\) !== null &&\s+tollFreeVerificationOpen\(tollFree.status, reading.approval\)/);
    for (const approval of ["not_filed", "rejected", "needs_changes", "pending", "approved", "paused", "suspended", "unknown"] as const) {
      expect(tollFreeVerificationOpen("awaiting_verification", approval)).toBe(true);
      expect(tollFreeVerificationOpen("active", approval)).toBe(["not_filed", "rejected", "needs_changes", "pending"].includes(approval));
      expect(tollFreeVerificationOpen("released", approval)).toBe(false);
    }
    expect(page).toContain("pickerProviderKind(process.env) !== null &&");
    expect(page).toContain('["not_filed", "needs_changes", "rejected", "unknown"].includes(reading.approval)');
  });
});
