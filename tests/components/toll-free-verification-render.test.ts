import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { BusinessDetails } from "@/app/(app)/settings/integrations/text-messaging/TollFreeVerification";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  startTollFreeVerificationAction: async () => ({ ok: false, message: "x" }),
  refreshTollFreeVerificationAction: async () => ({ ok: false }),
  startCustomerProfileAction: async () => ({ ok: false, message: "x" }),
  refreshCustomerProfileAction: async () => ({ ok: false }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { TollFreeVerification } = await import("@/app/(app)/settings/integrations/text-messaging/TollFreeVerification");

const html = (business: BusinessDetails | null = { status: null }, changes?: { reason: string | null }) =>
  renderToStaticMarkup(createElement(TollFreeVerification, { business, changes, simulated: false }) as ReactNode);

describe("asking the carrier to approve a toll-free number", () => {
  it("offers both pathways, sole proprietor and registered business, with none chosen for the owner", () => {
    const h = html();
    expect(h).toMatch(/value="sole_proprietor"\/>I work for myself/);
    expect(h).toMatch(/value="business"\/>My studio is a registered business/);
    expect(h).not.toContain("checked");
    expect(h).toMatch(/<button[^>]*disabled[^>]*>.*Open the approval form/);
  });
  it("Learn more says why the question is asked, and that Hone pays with no other account needed (Sam, 16 Dec)", () => {
    const more = /<details data-testid="learn-more"[\s\S]*<\/details>/.exec(html())![0];
    expect(more).toContain("Carriers check a sole proprietor and a registered business differently.");
    expect(more).toContain("Hone pays for the number and its approval.");
    expect(more).not.toContain("open=");
  });
  it.each([
    ["pending_review", "checking your business details", "Check for an answer"],
    ["in_review", "checking your business details", "Check for an answer"],
  ] as const)("a registered business whose details are %s sees %j and one button", (status, line, button) => {
    const h = html({ status });
    expect(h).toContain(line);
    expect(h).toContain(button);
    expect(h).not.toContain("Open the approval form");
  });
  it("refused business details can be corrected, or skipped for the approval form the server accepts without them", () => {
    const h = html({ status: "rejected" });
    expect(h).toContain("Your business details need changes. Correct them, or go on without them.");
    expect(h.match(/<button[^>]*>.*?<\/button>/g)!.map((b) => b.replace(/<[^>]+>/g, ""))).toEqual(["Open the business form", "Open the approval form"]);
  });
  it("approved business details lead straight to the approval form", () => {
    expect(html({ status: "approved" })).toContain("Open the approval form");
  });
  it("a refusal shows the reason with the form that corrects it", () => {
    const h = html({ status: "approved" }, { reason: "The phone carrier needs corrected details. Code 30485." });
    expect(h).toContain("Changes needed");
    expect(h).toContain("Code 30485.");
    expect(h).toContain("Open the approval form");
  });
});
