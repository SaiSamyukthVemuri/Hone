import { settlementCoverage } from "@/lib/billing/settlement-coverage";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
vi.mock("@/components/checkout-button", async () => {
  const { createElement: ce } = await import("react");
  return {
    CheckoutButton: ({
      appointmentId,
      status,
      variant,
      label,
    }: {
      appointmentId: string;
      status: string | null;
      variant?: string;
      label?: string;
    }) =>
      ce(
        "button",
        {
          "data-testid": "shared-checkout-button",
          "data-appointment": appointmentId,
          "data-status": status,
          "data-variant": variant ?? "primary",
        },
        label ?? "Checkout",
      ),
  };
});
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { AppointmentCheckoutCell } = await import(
  "@/components/appointment-checkout-cell"
);
const APPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function render(paymentState: string): string {
  return renderToStaticMarkup(
    createElement(AppointmentCheckoutCell, {
      appointmentId: APPT,
      status: "completed",
      paymentState,
    } as never) as ReactNode,
  );
}
const hasCheckout = (html: string) => html.includes("shared-checkout-button");
describe("attested outcomes that are SETTLED offer no Checkout", () => {
  it.each([
    ["settled_cash", "Paid"],
    ["settled_e_transfer", "Paid"],
    ["settled_other", "Paid"],
    ["settled_waived", "Fee waived"],
  ])("%s renders a neutral badge and NO Checkout", (state, label) => {
    const html = render(state);
    expect(html).toContain(`appointment-${state}`);
    expect(html).toContain(label);
    expect(hasCheckout(html)).toBe(false);
    expect(html).toContain("bg-status-neutral-surface");
    expect(html).not.toMatch(/success|emerald/);
  });
});
describe("a collected outcome of $0 reads unpaid and offers to collect the balance (0622)", () => {
  it("settlementDisplayState -> the row shows Still owes and Collect balance", async () => {
    const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");
    const state = settlementDisplayState({ method: "paid_cash", amountCents: 0, quotedAmountCents: 10000 });
    const html = render(state);
    expect(html).toContain("Still owes");
    expect(html).not.toContain("Paid");
    expect(html).toContain("Collect balance");
  });
});
describe("PARITY with 0187 and 0622: Checkout is offered only for methods OUTSIDE appointment_has_blocking_settlement, or for a balance that gets its own bill", () => {
  const sql = readFileSync(
    path.resolve(__dirname, "../../supabase/migrations/0187_appointment_settlement.sql"),
    "utf8",
  );
  const fn = sql.slice(sql.indexOf("create or replace function public.appointment_has_blocking_settlement("));
  const blocking = [...fn.slice(0, fn.indexOf("$$;", fn.indexOf("$$") + 2)).matchAll(/t\.method in \(([^)]*)\)/g)]
    .flatMap((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
  it("the blocking set was actually extracted from the SQL", () => {
    expect(blocking.length).toBeGreaterThanOrEqual(4);
    expect(blocking).not.toContain("still_owes");
  });
  it("every settlement method, at every amount against a quote, renders Checkout only if it is not blocking or a balance is left", async () => {
    const { SETTLEMENT_STATE_BY_METHOD, settlementDisplayState } = await import(
      "@/lib/billing/appointment-payment-state"
    );
    const methods = Object.keys(SETTLEMENT_STATE_BY_METHOD) as Array<keyof typeof SETTLEMENT_STATE_BY_METHOD>;
    expect(methods.filter((m) => !blocking.includes(m))).toEqual(["still_owes"]);
    for (const method of methods) {
      for (const quotedAmountCents of [null, 10000]) {
        for (const amountCents of [0, 1, 9999, 10000, 12000]) {
          const state = settlementDisplayState({ method, amountCents, quotedAmountCents });
          const balanceLeft = settlementCoverage(method, amountCents, quotedAmountCents).kind === "part";
          if (balanceLeft) expect(render(state)).toContain("Collect balance");
          if (hasCheckout(render(state))) {
            expect(
              blocking.includes(method) && !balanceLeft,
              `${method} (${amountCents}/${quotedAmountCents}) -> ${state} offers Checkout but 0187 blocks it`,
            ).toBe(false);
          }
        }
      }
    }
  });
  it("and a blocking method paid in full never reaches a Checkout-offering state (negative control: still_owes does)", async () => {
    const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");
    expect(hasCheckout(render(settlementDisplayState({ method: "still_owes", amountCents: 0, quotedAmountCents: 10000 })))).toBe(true);
    expect(hasCheckout(render(settlementDisplayState({ method: "paid_cash", amountCents: 10000, quotedAmountCents: 10000 })))).toBe(false);
  });
});
describe("still_owes states BOTH facts: unpaid, and still collectable", () => {
  it("renders the neutral Still owes badge AND a Checkout entry", () => {
    const html = render("settled_owing");
    expect(html).toContain("appointment-settled_owing");
    expect(html).toContain("Still owes");
    expect(hasCheckout(html)).toBe(true);
  });
  it("reuses the SHARED CheckoutButton, with the row's own appointment + status", () => {
    const html = render("settled_owing");
    expect(html).toContain(`data-appointment="${APPT}"`);
    expect(html).toContain('data-status="completed"');
    expect(html).toContain('data-variant="compact"');
  });
});
describe("the card-truth states are unchanged", () => {
  it("paid renders the emerald verified badge and no Checkout", () => {
    const html = render("paid");
    expect(html).toContain("appointment-payment-paid");
    expect(html).toContain("bg-success-surface");
    expect(html).toContain("Paid");
    expect(hasCheckout(html)).toBe(false);
  });
  it("processing renders the amber processing badge and no Checkout", () => {
    const html = render("processing");
    expect(html).toContain("appointment-payment-processing");
    expect(html).toContain("Processing");
    expect(hasCheckout(html)).toBe(false);
  });
  it("a PARTIAL refund reads Partly refunded, keeps the badge and offers nothing (HON-188)", () => {
    const html = render("refunded");
    expect(html).toContain("appointment-payment-refunded");
    expect(html).toContain("Partly refunded");
    expect(html).not.toMatch(/>\s*Refunded/);
    expect(hasCheckout(html)).toBe(false);
  });
  it("a refund still in flight at Stripe reads Refund pending and offers nothing (HON-159)", () => {
    const html = render("refund_pending");
    expect(html).toContain("appointment-payment-refund_pending");
    expect(html).toContain("Refund pending");
    expect(html).not.toContain("Refunded");
    expect(hasCheckout(html)).toBe(false);
  });
  it.each(["refunded", "refunded_full"])("%s is not drawn as money in", (state) => {
    expect(render(state)).not.toMatch(/success|emerald/);
  });
  it("a refund still in flight at Stripe reads Refund pending and offers nothing (HON-159)", () => {
    const html = render("refund_pending");
    expect(html).toContain("appointment-payment-refund_pending");
    expect(html).toContain("Refund pending");
    expect(html).not.toContain("Refunded");
    expect(hasCheckout(html)).toBe(false);
  });
  it("a FULL refund keeps its badge plus the Record outcome route", () => {
    const html = render("refunded_full");
    expect(html).toContain("appointment-payment-refunded_full");
    expect(html).toContain("Refunded");
    expect(hasCheckout(html)).toBe(true);
    expect(html).toContain("Record outcome");
  });
  it("an unsettled chargeable visit still offers ordinary Checkout", () => {
    const html = render("chargeable");
    expect(hasCheckout(html)).toBe(true);
    expect(html).toContain(">Checkout<");
  });
});
describe("the progression still_owes -> paid by card", () => {
  it("verified card money OUTRANKS the attestation in the row state", () => {
    expect(render("settled_owing")).toContain("Still owes");
    expect(render("paid")).toContain("bg-success-surface");
    expect(hasCheckout(render("paid"))).toBe(false);
  });
  it("an in-flight charge shows Processing rather than the attestation", () => {
    expect(render("processing")).toContain("Processing");
    expect(hasCheckout(render("processing"))).toBe(false);
  });
});
describe("there is exactly ONE checkout implementation", () => {
  it("the cell imports the shared CheckoutButton and defines no other", () => {
    const CELL = readFileSync(
      path.resolve(__dirname, "../..", "components/appointment-checkout-cell.tsx"),
      "utf8",
    );
    expect(CELL).toMatch(
      /import \{ CheckoutButton \} from "@\/components\/checkout-button"/,
    );
    expect(CELL).not.toMatch(/QuickCheckoutModal|useState|onClick=/);
    const opens = [...CELL.matchAll(/<CheckoutButton/g)];
    expect(opens.length).toBeGreaterThanOrEqual(3);
  });
});
describe("HON-45: a part payment is never badged as the visit paid", () => {
  it.each([
    ["settled_cash_part", "Part paid \u00b7 cash"],
    ["settled_e_transfer_part", "Part paid \u00b7 e-transfer"],
    ["settled_other_part", "Part paid \u00b7 other"],
  ])("%s renders %s, neutral, and offers to collect the balance", (state, label) => {
    const html = render(state);
    expect(html).toContain(`appointment-${state}`);
    expect(html).toContain(label);
    expect(html).not.toMatch(/>\s*Paid/);
    expect(html).toContain("Collect balance");
    expect(html).toContain("bg-status-neutral-surface");
    expect(html).not.toMatch(/success|emerald/);
  });
});
describe("a part payment shows its total, paid and balance owing beside the badge", () => {
  const partPaid = { totalCents: 11300, paidCents: 5000, owedCents: 6300, waivedCents: 0, returnedCents: 0, unconfirmedCents: 0 };
  const part = (over: Record<string, unknown>) => renderToStaticMarkup(createElement(AppointmentCheckoutCell, { appointmentId: APPT, status: "completed", partPaid, ...over } as never) as ReactNode);
  it("on a recorded payment", () => {
    const html = part({ paymentState: "settled_cash_part" });
    expect(html).toContain("Part paid · cash");
    expect(html).toContain("Total $113.00 · Paid $50.00 · Remaining balance $63.00");
  });
  it("on the dashboard, only the words Part paid and no amount", () => {
    const html = part({ partPaid: undefined, isPartPaid: true, paymentState: "chargeable", billed: true });
    expect(html).toContain(">Part paid<");
    expect(html).not.toContain("Not paid yet");
    expect(html).not.toMatch(/\$|\d\.\d{2}|Remaining balance/);
    expect(part({ partPaid: undefined, isPartPaid: true, paymentState: "settled_cash_part" })).not.toContain("$");
  });
  it("on a billed visit, which is Part paid and not Not paid yet, and keeps Checkout", () => {
    const html = part({ paymentState: "chargeable", billed: true });
    expect(html).toContain(">Part paid<");
    expect(html).not.toContain("Not paid yet");
    expect(html).toContain("Remaining balance $63.00");
    expect(hasCheckout(html)).toBe(true);
  });
  it("an unconfirmed record says Payment not confirmed with no balance and no Checkout", () => {
    const html = render("payment_not_confirmed");
    expect(html).toContain("Payment not confirmed");
    expect(html).not.toMatch(/Remaining balance|Part paid|\$/);
    expect(hasCheckout(html)).toBe(false);
  });
});
describe("a completed, unpaid, chargeable visit reads Not paid yet", () => {
  it("chargeable renders the Not paid yet label AND the ordinary Checkout", () => {
    const html = render("chargeable");
    expect(html).toContain('data-testid="appointment-not-paid-yet"');
    expect(html).toContain("Not paid yet");
    expect(hasCheckout(html)).toBe(true);
    expect(html).not.toMatch(/success|emerald/);
    expect(html).not.toContain("Paid<");
  });
  it.each([
    "paid",
    "processing",
    "refunded",
    "refund_pending",
    "refunded_full",
    "free",
    "unavailable",
    "no_session",
    "settled_cash",
    "settled_waived",
    "settled_owing",
    "settled_collected_none",
    "payment_not_confirmed",
  ])("%s never renders the Not paid yet label (no claim beyond what is known)", (state) => {
    expect(render(state)).not.toContain("Not paid yet");
  });
  it("a visit that is not completed renders nothing at all", () => {
    const html = renderToStaticMarkup(
      createElement(AppointmentCheckoutCell, {
        appointmentId: APPT,
        status: "confirmed",
        paymentState: "chargeable",
      } as never) as ReactNode,
    );
    expect(html).toBe("");
  });
});
describe("a BILLED visit keeps a payment-management entry point whatever its badge says (Codex P1 on #1827)", () => {
  const renderBilled = (paymentState: string, billed: boolean) =>
    renderToStaticMarkup(createElement(AppointmentCheckoutCell, { appointmentId: APPT, status: "completed", paymentState, billed } as never) as ReactNode);
  it.each(["paid", "unavailable"])("a billed %s visit shows its truthful badge AND Manage payments through the shared checkout entry", (state) => {
    const html = renderBilled(state, true);
    expect(html).toContain(`appointment-payment-${state}`);
    expect(hasCheckout(html)).toBe(true);
    expect(html).toContain("Manage payments");
    expect(html).toContain(`data-appointment="${APPT}"`);
  });
  it("a billed visit with a Stripe refund awaiting the owner says exactly that, never 'Payment status unavailable', and keeps Manage payments", () => {
    const html = renderBilled("refund_review", true);
    expect(html).toContain("appointment-payment-refund-review");
    expect(html).toContain("Stripe refund awaiting owner confirmation");
    expect(html).not.toContain("Payment status unavailable");
    expect(html).toContain("Manage payments");
  });
  it.each(["paid", "unavailable"])("a NON-billed %s visit is unchanged: no Manage payments", (state) => {
    const html = renderBilled(state, false);
    expect(hasCheckout(html)).toBe(false);
    expect(html).not.toContain("Manage payments");
  });
});

describe("a billed visit with a refund not settled keeps Manage payments beside the card's words", () => {
  function renderBilled(paymentState: string): string {
    return renderToStaticMarkup(
      createElement(AppointmentCheckoutCell, { appointmentId: APPT, status: "completed", paymentState, billed: true } as never) as ReactNode,
    );
  }
  it.each([
    ["refund_needs_review", "Refund needs review"],
    ["refund_action", "Refund needs action at Stripe"],
    ["refund_pending", "Refund pending"],
  ])("%s shows %s and the Manage payments button", (state, words) => {
    const html = renderBilled(state);
    expect(html).toContain(words);
    expect(hasCheckout(html)).toBe(true);
    expect(html).toContain("Manage payments");
  });
});
