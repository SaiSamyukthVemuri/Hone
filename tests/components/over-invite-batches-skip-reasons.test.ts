import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { OverInviteBatches } = await import("@/components/waitlist/over-invite-batches");
const { tallyItems } = await import("@/lib/waitlist/over-invite-progress");
const noop = async () => ({ state: "idle" as const });
function render(rows: { state: string; reason_class: string | null }[]) {
  const batch = { id: "b1", confirmedAt: "2026-12-17T10:00:00Z", quantity: rows.length, fitShown: 0, liveShown: 0, progress: tallyItems(rows) };
  return renderToStaticMarkup(createElement(OverInviteBatches, { batches: [batch], retryAction: noop, stopAction: noop, unknownRetryAction: noop, renderedAt: Date.parse("2026-12-17T11:00:00Z") }));
}
describe("the owner sees why a background item was not sent (PD-P19-01)", () => {
  it("names a filled opening and an ended opening instead of a blank 'not sent'", () => {
    const html = render([
      { state: "skipped", reason_class: "opening_filled" },
      { state: "skipped", reason_class: "opening_filled" },
      { state: "skipped", reason_class: "opening_expired" },
      { state: "sent", reason_class: null },
    ]);
    expect(html).toContain("2 not sent: Opening already filled");
    expect(html).toContain("1 not sent: Opening has ended");
    expect(html).toContain("0 not sent");
    expect(html).not.toMatch(/—/);
  });
  it("shows neither reason when no item was skipped for it", () => {
    const html = render([{ state: "sent", reason_class: null }]);
    expect(html).not.toContain("Opening already filled");
    expect(html).not.toContain("Opening has ended");
  });
});
