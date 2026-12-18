import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  startCustomerProfileAction: async () => ({ ok: false, message: "x" }),
  refreshCustomerProfileAction: async () => ({ ok: false }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { BusinessProfile } = await import("@/app/(app)/settings/integrations/text-messaging/BusinessProfile");

describe("the business profile step", () => {
  it("is for registered businesses, says sole proprietors skip it, and shows the status", () => {
    const h = renderToStaticMarkup(createElement(BusinessProfile, { statusLine: "Not submitted yet.", canSubmit: true }) as ReactNode);
    expect(h).toContain("Business profile (registered businesses)");
    expect(h).toContain("Sole proprietors skip this step.");
    expect(h).toContain("Not submitted yet.");
    expect(h).toContain("Open the business profile form");
  });
  it("in review or approved, it offers only the status check", () => {
    const h = renderToStaticMarkup(createElement(BusinessProfile, { statusLine: "Submitted.", canSubmit: false }) as ReactNode);
    expect(h).not.toContain("Open the business profile form");
    expect(h).toContain("Check Twilio&#x27;s answer now");
  });
});
