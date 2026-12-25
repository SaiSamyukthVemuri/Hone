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
    expect(html).toContain("Part paid · cash");
    expect(html).toContain("Total $100.00 · Paid $20.00 · Remaining balance $80.00");
    expect(html).not.toMatch(/>\s*Paid ·/);
  });
  it("a full payment keeps the existing wording and shows no shortfall", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 10000, settledQuotedCents: 10000 });
    expect(html).not.toContain("Part paid");
    expect(html).not.toContain("Remaining balance");
  });
});
describe("0446: a taxed settlement is compared before tax, like for like", () => {
  it("$75.00 collected on an $80.00 visit at 10% shows part paid, never paid in full", () => {
    const settledFeeTax = { subtotalCents: 8000, taxCents: 800, lines: [{ label: "Tax", taxCents: 800 }] };
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 7500, settledSubtotalCents: 6818, settledQuotedCents: 8000, settledFeeTax });
    expect(html).toContain("Part paid · cash");
    expect(html).toContain("Total $88.00 · Paid $75.00 · Remaining balance $13.00");
  });
  it("the same payment whose recorded tax cannot be read says Payment not confirmed and shows no balance", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 7500, settledSubtotalCents: 6818, settledQuotedCents: 8000 });
    expect(html).toContain("Payment not confirmed · cash");
    expect(html).not.toMatch(/Part paid|Remaining balance|\$/);
  });
  it("a payment in another currency says Payment not confirmed and shows no balance", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 5000, settledQuotedCents: 8000, settledOtherCurrency: true });
    expect(html).toContain("Payment not confirmed · cash");
    expect(html).not.toMatch(/Part paid|Remaining balance|\$/);
  });
  it("a collected outcome of $0.00 owes the whole fee and is never Paid", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 0, settledQuotedCents: 8000 });
    expect(html).toContain("Still owes");
    expect(html).toContain("Remaining balance $80.00");
    expect(html).not.toContain("Paid");
  });
  it("exactly $88.00 collected on an $80.00 visit at 10% is paid in full", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 8800, settledSubtotalCents: 8000, settledQuotedCents: 8000 });
    expect(html).toContain("$88.00");
    expect(html).not.toContain("Part paid");
  });
});
describe("the recorded tax is part of what is still owed", () => {
  const settledFeeTax = { subtotalCents: 10000, taxCents: 1300, lines: [{ label: "HST", taxCents: 1300 }] };
  it("$50.00 collected on a $100.00 visit with $13.00 HST shows Total, Paid and Remaining balance and the breakdown", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 5000, settledSubtotalCents: 4425, settledQuotedCents: 10000, settledFeeTax });
    expect(html).toContain("Part paid · cash");
    expect(html).toContain("Total $113.00 · Paid $50.00 · Remaining balance $63.00");
    expect(html).toContain("Service $100.00 + HST $13.00, less $50.00 already settled");
    expect(html).not.toContain("before tax");
  });
  it("a visit marked still owing shows the taxed amount with its breakdown; a waived one shows none", () => {
    expect(render({ settledMethod: "still_owes", settledAmountCents: 11300, settledSubtotalCents: 10000, settledQuotedCents: 10000, settledFeeTax })).toMatch(/\$113\.00.*Service \$100\.00 \+ HST \$13\.00</);
    expect(render({ settledMethod: "waived", settledAmountCents: 10000, settledQuotedCents: 10000, settledFeeTax: null })).not.toContain("settled-fee-tax");
  });
});
