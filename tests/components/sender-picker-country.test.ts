import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  connectSenderNumberAction: async () => ({ ok: true, message: null }),
  retrySavedSenderNumberAction: async () => ({ ok: true, message: null }),
  searchSenderNumbersAction: async () => ({ ok: true, message: null }),
  selectSenderNumberAction: async () => ({ ok: true, message: null }),
  sendTestNumberCodeAction: async () => ({ ok: true, message: null }),
  checkTestNumberCodeAction: async () => ({ ok: true, message: null }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { SenderPicker } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPicker");
const { PickerCandidates } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPickerSteps");
const render = (country: "US" | "CA" | null) =>
  renderToStaticMarkup(createElement(SenderPicker, { country, identityPrefill: { displayName: null, helpContact: null }, resume: null }) as ReactNode);

describe("the number search follows the studio's confirmed country (Sam, 16 Dec)", () => {
  it("no confirmed country: a confirmation state, no search and no country picker", () => {
    const out = render(null);
    expect(out).toContain('data-picker-step="country-not-confirmed"');
    expect(out).not.toContain('data-picker-step="search"');
    expect(out).not.toContain("<select");
  });
  it("a confirmed US studio: the country is shown, carried as US, with no area-code search", () => {
    const out = render("US");
    expect(out).toContain('data-picker-country="US"');
    expect(out).toMatch(/name="country" value="US"/);
    expect(out).not.toContain('name="areaCode"');
    expect(out).not.toContain("<select");
  });
  it("a confirmed Canadian studio is never defaulted to the US", () => {
    const out = render("CA");
    expect(out).toMatch(/name="country" value="CA"/);
    expect(out).not.toMatch(/value="US"/);
  });
});

describe("choosing a number", () => {
  it("each number is in North American format, marked included in the plan, with a selected state and no price", () => {
    const out = renderToStaticMarkup(
      createElement(PickerCandidates, {
        candidates: [
          { phoneNumber: "+18445550100", formatted: "(844) 555-0100", locality: null, region: null },
          { phoneNumber: "+18445550101", formatted: "(844) 555-0101", locality: null, region: null },
        ],
      }) as ReactNode,
    );
    expect(out.match(/data-picker-candidate/g)).toHaveLength(2);
    expect(out).toContain("(844) 555-0100");
    expect(out.match(/Included in your plan/g)).toHaveLength(2);
    expect(out).toContain("has-[:checked]");
    expect(out).not.toMatch(/\$\d/);
  });
});
