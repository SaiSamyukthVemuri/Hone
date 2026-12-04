import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// PAY-SETTLE / 0187 — WHAT THE DASHBOARD/CALENDAR ROW ACTUALLY RENDERS.
//
// Rendered output, not a source grep, because the finding this file pins was
// invisible in the source: `settled_owing` sat in the same map as the four
// collected/waived outcomes and inherited their badge-only branch. Every layer
// underneath deliberately permits a still-owing visit to be charged later —
// the SQL blocking set excludes it, prepareSessionPaymentChargeAction lets it
// through, settlementIsOutranked exists for exactly that progression — and the
// row silently removed the door.

vi.mock("@/components/checkout-button", async () => {
  const { createElement: ce } = await import("react");
  return {
    // Rendered as a marker element so the tests can assert the SHARED entry
    // point was used, with the props it was given, rather than some second
    // checkout implementation that merely looks similar.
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
    // Neutral, never emerald: an attestation is not verified money.
    expect(html).toContain("bg-neutral-100");
    expect(html).not.toContain("emerald");
  });
});

describe("a collected outcome of $0 reads unpaid and offers no Checkout (Codex P2)", () => {
  it("settlementDisplayState -> the row shows Still owes and NO Checkout", async () => {
    const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");
    const state = settlementDisplayState({ method: "paid_cash", amountCents: 0, quotedAmountCents: 10000 });
    const html = render(state);
    expect(html).toContain("Still owes");
    expect(html).not.toContain("Paid");
    expect(hasCheckout(html)).toBe(false);
  });
});

describe("PARITY with 0187: Checkout is offered only for methods OUTSIDE appointment_has_blocking_settlement", () => {
  // The blocking set is read from the migration, not copied by hand, so the
  // cell and the SQL cannot drift apart again (Insurance PEER-1248-DELTA-3 C2).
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

  it("every settlement method, at every amount against a quote, renders Checkout only if it is not blocking", async () => {
    const { SETTLEMENT_STATE_BY_METHOD, settlementDisplayState } = await import(
      "@/lib/billing/appointment-payment-state"
    );
    const methods = Object.keys(SETTLEMENT_STATE_BY_METHOD) as Array<keyof typeof SETTLEMENT_STATE_BY_METHOD>;
    // Every method the display layer knows is classified by the SQL one way or the other.
    expect(methods.filter((m) => !blocking.includes(m))).toEqual(["still_owes"]);
    for (const method of methods) {
      for (const quotedAmountCents of [null, 10000]) {
        for (const amountCents of [0, 1, 9999, 10000, 12000]) {
          const state = settlementDisplayState({ method, amountCents, quotedAmountCents });
          if (hasCheckout(render(state))) {
            expect(
              blocking.includes(method),
              `${method} (${amountCents}/${quotedAmountCents}) -> ${state} offers Checkout but 0187 blocks it`,
            ).toBe(false);
          }
        }
      }
    }
  });

  it("and a blocking method never reaches a Checkout-offering state (negative control: still_owes does)", async () => {
    const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");
    expect(hasCheckout(render(settlementDisplayState({ method: "still_owes", amountCents: 0, quotedAmountCents: 10000 })))).toBe(true);
    expect(hasCheckout(render(settlementDisplayState({ method: "paid_cash", amountCents: 0, quotedAmountCents: 10000 })))).toBe(false);
  });
});

describe("still_owes states BOTH facts: unpaid, and still collectable", () => {
  it("renders the neutral Still owes badge AND a Checkout entry", () => {
    const html = render("settled_owing");
    expect(html).toContain("appointment-settled_owing");
    expect(html).toContain("Still owes");
    expect(hasCheckout(html)).toBe(true);
  });

  it("the badge stays neutral and is never relabelled Paid", () => {
    const html = render("settled_owing");
    expect(html).toContain("bg-neutral-100");
    expect(html).not.toContain("emerald");
    // "Still owes" is the whole label; nothing here claims payment.
    const badge = html.slice(html.indexOf("appointment-settled_owing"));
    expect(badge.slice(0, 200)).not.toMatch(/>\s*Paid/);
  });

  it("uses the ORDINARY Checkout wording, not 'Record outcome'", () => {
    // An outcome has already been recorded. This is the ordinary card path for
    // money that is still owed.
    const html = render("settled_owing");
    expect(html).toContain(">Checkout<");
    expect(html).not.toContain("Record outcome");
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
    expect(html).toContain("emerald");
    expect(html).toContain("Paid");
    expect(hasCheckout(html)).toBe(false);
  });

  it("processing renders the amber processing badge and no Checkout", () => {
    const html = render("processing");
    expect(html).toContain("appointment-payment-processing");
    expect(html).toContain("Processing");
    expect(hasCheckout(html)).toBe(false);
  });

  it("a PARTIAL/unproven refund keeps the badge and offers nothing", () => {
    const html = render("refunded");
    expect(html).toContain("appointment-payment-refunded");
    expect(html).toContain("Refunded");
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
    // The settlement row stays in the database as history; the DISPLAY simply
    // stops leading with it once Hone holds verified money. Proven as the pure
    // ranking in tests/lib/billing/appointment-settlement.test.ts; asserted
    // here as what the row shows at each end of the progression.
    expect(render("settled_owing")).toContain("Still owes");
    expect(render("paid")).toContain("emerald");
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
    // No second modal, no second entry point, no hand-rolled button.
    expect(CELL).not.toMatch(/QuickCheckoutModal|useState|onClick=/);
    // Every entry point in the file is the shared component.
    const opens = [...CELL.matchAll(/<CheckoutButton/g)];
    expect(opens.length).toBeGreaterThanOrEqual(3);
  });
});

describe("HON-45: a part payment is never badged as the visit paid", () => {
  it.each([
    ["settled_cash_part", "Part paid \u00b7 cash"],
    ["settled_e_transfer_part", "Part paid \u00b7 e-transfer"],
    ["settled_other_part", "Part paid \u00b7 other"],
  ])("%s renders %s, neutral, with no Checkout", (state, label) => {
    const html = render(state);
    expect(html).toContain(`appointment-${state}`);
    expect(html).toContain(label);
    expect(html).not.toMatch(/>\s*Paid/);
    expect(hasCheckout(html)).toBe(false);
    expect(html).toContain("bg-neutral-100");
    expect(html).not.toContain("emerald");
  });
});


// A completed visit with NO card money and NO settlement says so.
// Cardless completion already works and records nothing as paid; the gap was
// that the row showed only a Checkout button, with no statement that the visit
// is unpaid. The label is a neutral fact (never emerald, never "Paid"), sits
// BESIDE Checkout, and is claimed only for `chargeable` (a session exists, no
// terminal charge or settlement, and the price is not explicitly zero; an
// unpriced visit also qualifies).
describe("a completed, unpaid, chargeable visit reads Not paid yet", () => {
  it("chargeable renders the Not paid yet label AND the ordinary Checkout", () => {
    const html = render("chargeable");
    expect(html).toContain('data-testid="appointment-not-paid-yet"');
    expect(html).toContain("Not paid yet");
    expect(hasCheckout(html)).toBe(true);
    expect(html).not.toContain("emerald");
    expect(html).not.toContain("Paid<");
  });

  it.each([
    "paid",
    "processing",
    "refunded",
    "refunded_full",
    "free",
    "unavailable",
    "no_session",
    "settled_cash",
    "settled_waived",
    "settled_owing",
    "settled_collected_none",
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
