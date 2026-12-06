import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: (props: { href: string; children?: ReactNode }) =>
      react.createElement("a", { href: props.href }, props.children),
  };
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SessionPaymentPrepareCard } = await import(
  "@/components/session-payment-prepare-card"
);

const ELIGIBILITY = {
  eligible: true as const,
  session: {
    id: "sess-1",
    modality: "electrolysis",
    startedAt: null,
    endedAt: null,
    pricePaidCents: null,
  },
  appointment: { id: "appt-1", status: "completed", startsAt: null },
  client: { id: "client-1", name: "Test Client" },
  card: { id: "card-1", brand: "visa", last4: "4242", expMonth: 12, expYear: 2030 },
  cardAuthorization: {
    signatureId: "sig-1",
    templateVersion: 2,
    signedAt: "2026-01-01T00:00:00.000Z",
  },
  stripeAccountId: "acct_1",
  stripeCustomerId: "cus_1",
  stripePaymentMethodId: "pm_1",
  existingAttempts: [],
  jurisdiction: { country: "CA" as const, currency: "cad" as const },
};

const REFERENCE = {
  kind: "resolved" as const,
  amountCents: 12_000,
  source: "service_price" as const,
  serviceName: "Electrolysis 60 min",
  durationMinutes: 60,
  customPricingNote: null,
};

const noop = async () => ({ ok: false as const, error: "not called" });

function render(
  overrides: {
    amountResult?: unknown;
    isOwner?: boolean;
  } = {},
): string {
  const amountResult =
    "amountResult" in overrides ? overrides.amountResult : REFERENCE;
  return renderToStaticMarkup(
    createElement(SessionPaymentPrepareCard, {
      sessionId: "sess-1",
      clientId: "client-1",
      eligibility: ELIGIBILITY,
      amountResult: amountResult as never,
      isOwner: overrides.isOwner ?? true,
      prepareAction: noop as never,
      executeAction: noop as never,
      sendReceiptAction: noop as never,
      refundAction: noop as never,
    } as never),
  );
}

function inputTag(html: string, name: string): string | null {
  const m = html.match(
    new RegExp(`<input[^>]*name="${name}"[^>]*>`),
  );
  return m ? m[0] : null;
}

describe("the prepare form offers an editable final charge", () => {
  it("renders a final-charge input the practitioner can type into", () => {
    const html = render();
    const tag = inputTag(html, "final_amount_dollars");
    expect(tag).not.toBeNull();
    expect(tag).not.toMatch(/readonly/i);
    expect(tag).not.toMatch(/disabled/i);
    expect(tag).not.toMatch(/type="hidden"/i);
  });

  it("defaults the final charge to the current reference amount", () => {
    const tag = inputTag(render(), "final_amount_dollars")!;
    expect(tag).toMatch(/value="120\.00"/);
  });

  it("labels the field so it is reachable by name, not by position", () => {
    const html = render();
    expect(html).toMatch(/Final charge \(CAD\)/);
  });

  it("uses a numeric-friendly keyboard and a real touch target", () => {
    const html = render();
    const tag = inputTag(html, "final_amount_dollars")!;
    expect(tag).toMatch(/inputmode="decimal"/i);
    expect(tag).toMatch(/min-h-\[44px\]/);
  });

  it("tells the practitioner what the field is for", () => {
    expect(render()).toMatch(
      /Change this for a discount, product\/add-on, or other adjustment\./,
    );
  });

  it("is not buried behind an Advanced disclosure", () => {
    const html = render();
    const field = html.indexOf('name="final_amount_dollars"');
    expect(field).toBeGreaterThan(-1);
    const detailsBefore = html.slice(0, field).lastIndexOf("<details");
    const detailsClosed = html.slice(0, field).lastIndexOf("</details>");
    expect(detailsBefore).toBeLessThanOrEqual(detailsClosed);
  });
});

describe("the booked-service price stays visible as secondary context", () => {
  it("names the booked service and its current price", () => {
    const html = render();
    expect(html).toMatch(/Booked service/);
    expect(html).toMatch(/Electrolysis 60 min/);
    expect(html).toMatch(/60 min/);
    expect(html).toMatch(/\$120\.00/);
  });

  it("still submits the displayed reference for the stale-price check", () => {
    const tag = inputTag(render(), "expected_amount_cents")!;
    expect(tag).toMatch(/type="hidden"/);
    expect(tag).toMatch(/value="12000"/);
  });

  it("identifies a client-specific reference truthfully", () => {
    const html = render({
      amountResult: {
        ...REFERENCE,
        source: "custom_pricing",
        customPricingNote: "Long-standing client",
      },
    });
    expect(html).toMatch(/Client-specific price for this service\./);
    expect(html).toMatch(/Long-standing client/);
  });

  it("does not present the reference as the immutable total", () => {
    const html = render();
    const reference = html.indexOf("Booked service");
    const finalField = html.indexOf('name="final_amount_dollars"');
    expect(reference).toBeGreaterThan(-1);
    expect(reference).toBeLessThan(finalField);
  });
});

describe("the adjustment reason appears only once the total differs", () => {
  it("is absent on first render, when final still equals the reference", () => {
    const html = render();
    expect(inputTag(html, "adjustment_reason")).toBeNull();
    expect(html).not.toMatch(/Reason for adjustment/);
  });

  it("is absent for an UNPARSEABLE prefill, so the form can still be submitted", () => {
    const html = render({
      amountResult: { ...REFERENCE, amountCents: 500_000 },
    });
    const tag = inputTag(html, "final_amount_dollars")!;
    expect(tag).toMatch(/value="5000\.00"/);
    expect(inputTag(html, "adjustment_reason")).toBeNull();
    expect(html).not.toMatch(/Reason for adjustment/);
    expect(html).toMatch(/Checkout with Stripe/);
  });

  it("is absent for a zero reference-equal prefill of any size", () => {
    for (const cents of [1, 99, 12_000, 199_999, 200_000]) {
      const html = render({ amountResult: { ...REFERENCE, amountCents: cents } });
      expect(inputTag(html, "adjustment_reason")).toBeNull();
    }
  });
});

describe("a non-owner is offered the ordinary checkout", () => {
  it("still sees the field, because preparing at the reference is allowed", () => {
    const html = render({ isOwner: false });
    expect(inputTag(html, "final_amount_dollars")).not.toBeNull();
  });

  it("is not shown an owner-only warning before she has changed anything", () => {
    const html = render({ isOwner: false });
    expect(html).not.toMatch(/Only the studio owner can change/);
    expect(inputTag(html, "adjustment_reason")).toBeNull();
  });
});

describe("Stripe checkout on the session form", () => {
  it("names Stripe on the payment button", () => {
    expect(render()).toMatch(/Checkout with Stripe/);
  });

  it("still says preparation moves no money", () => {
    expect(render()).toContain("You will review and confirm this amount before your client’s card is charged.");
  });
});

describe("pricing that was never chargeable offers no editable total", () => {
  it("renders no final-charge input for a free service", () => {
    const html = render({
      amountResult: {
        kind: "free",
        serviceName: "Consultation",
        durationMinutes: 15,
      },
    });
    expect(inputTag(html, "final_amount_dollars")).toBeNull();
    expect(html).toMatch(/Consultation is free/);
  });

  it("renders no final-charge input when the price is unresolved", () => {
    const html = render({
      amountResult: { kind: "missing_price", serviceName: "Electrolysis 60 min" },
    });
    expect(inputTag(html, "final_amount_dollars")).toBeNull();
  });

  it("renders no final-charge input when pricing could not be loaded", () => {
    const html = render({ amountResult: null });
    expect(inputTag(html, "final_amount_dollars")).toBeNull();
  });
});
