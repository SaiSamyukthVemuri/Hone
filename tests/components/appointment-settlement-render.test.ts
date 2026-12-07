import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: async () => ({ ok: true }),
  waiveAppointmentFeeAction: async () => ({ ok: true }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { AppointmentSettlementControls } = await import(
  "@/components/appointment-settlement-controls"
);
const { createElement } = await import("react");
const APPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function render(props: Record<string, unknown>): string {
  return renderToStaticMarkup(
    createElement(AppointmentSettlementControls, {
      appointmentId: APPT,
      isOwner: false,
      ...props,
    } as never) as ReactNode,
  );
}
describe("an UNSETTLED visit offers the outcomes", () => {
  it("withholds Waive from a non-owner, and says why rather than hiding silently", () => {
    const html = render({ settledMethod: null, isOwner: false });
    expect(html).not.toContain("settlement-open-waived");
    expect(html).toContain("Waiving a fee is a studio-owner decision.");
  });
  it("offers Waive to an owner", () => {
    const html = render({ settledMethod: null, isOwner: true });
    expect(html).toContain("settlement-open-waived");
  });
});
describe("a SETTLED visit shows the outcome and offers nothing further", () => {
  it("renders the recorded outcome, and NO action buttons", () => {
    const html = render({
      settledMethod: "paid_cash",
      settledAmountCents: 4500,
      isOwner: true,
    });
    expect(html).toContain("appointment-settlement-recorded");
    expect(html).toContain("Paid");
    expect(html).toContain("cash");
    for (const m of [
      "paid_cash",
      "paid_e_transfer",
      "paid_other_external",
      "still_owes",
      "waived",
    ]) {
      expect(html).not.toContain(`settlement-open-${m}`);
      expect(html).not.toContain(`settlement-confirm-${m}`);
    }
    expect(html).not.toContain("settlement-amount");
  });
  it("every method renders its own badge, never a bare 'Paid'", () => {
    const seen = new Set<string>();
    for (const m of [
      "paid_cash",
      "paid_e_transfer",
      "paid_other_external",
      "waived",
      "still_owes",
    ]) {
      const html = render({ settledMethod: m, settledAmountCents: 1000 });
      const label = html.slice(html.indexOf("font-medium"), html.indexOf("font-medium") + 200);
      seen.add(label);
      expect(html).toContain("appointment-settlement-recorded");
    }
    expect(seen.size).toBe(5);
  });
});
describe("HON-45: a part payment is not shown as the visit paid", () => {
  it("names the shortfall when the amount collected is below the quoted price", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 2000, settledQuotedCents: 10000 });
    expect(html).toContain("Part paid");
    expect(html).toContain("$80.00");
    expect(html).toContain("still owed");
  });
  it("a full payment keeps the existing wording and shows no shortfall", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 10000, settledQuotedCents: 10000 });
    expect(html).not.toContain("Part paid");
    expect(html).not.toContain("still owed");
  });
});
