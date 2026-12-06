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
  it("renders every practitioner action", () => {
    const html = render({ settledMethod: null });
    for (const m of ["paid_cash", "paid_e_transfer", "paid_other_external", "still_owes"]) {
      expect(html).toContain(`settlement-open-${m}`);
    }
    expect(html).toContain("appointment-settlement-controls");
  });

  it("withholds Waive from a non-owner, and says why rather than hiding silently", () => {
    const html = render({ settledMethod: null, isOwner: false });
    expect(html).not.toContain("settlement-open-waived");
    expect(html).toContain("Waiving a fee is a studio-owner decision.");
  });

  it("offers Waive to an owner", () => {
    const html = render({ settledMethod: null, isOwner: true });
    expect(html).toContain("settlement-open-waived");
  });

  it("explains external collection before the practitioner records a payment", () => {
    const html = render({ initialMethod: "paid_e_transfer" });
    expect(html).toContain("External payments are recorded by the studio. Hone does not collect or verify them.");
    expect(html).toContain('data-testid="settlement-confirm-paid_e_transfer"');
    expect(html).not.toContain("appointment-settlement-recorded");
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

  it("shows the amount, and marks it as attested rather than verified", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 4500 });
    expect(html).toContain("45.00");
    expect(html).toContain("Recorded by the studio, not verified by Hone");
  });

  it("tells a non-owner that correction is an owner decision", () => {
    const html = render({ settledMethod: "waived", settledAmountCents: 4500, isOwner: false });
    expect(html).toContain("Ask the studio owner");
    expect(html).not.toContain("settlement-open-waived");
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
  it("no quote on record shows no claim either way", () => {
    const html = render({ settledMethod: "paid_cash", settledAmountCents: 2000 });
    expect(html).not.toContain("Part paid");
  });
});
