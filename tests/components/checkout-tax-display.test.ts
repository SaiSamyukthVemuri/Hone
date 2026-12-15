import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("next/link", async () => {
  const react = await import("react");
  return { default: (props: { href: string; children?: ReactNode }) => react.createElement("a", { href: props.href }, props.children) };
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SessionPaymentPrepareCard } = await import("@/components/session-payment-prepare-card");

const ELIGIBILITY = {
  eligible: true as const,
  session: { id: "sess-1", modality: "electrolysis", startedAt: null, endedAt: null, pricePaidCents: null },
  appointment: { id: "appt-1", status: "completed", startsAt: null },
  client: { id: "client-1", name: "Test Client" },
  card: { id: "card-1", brand: "visa", last4: "4242", expMonth: 12, expYear: 2030 },
  cardAuthorization: { signatureId: "sig-1", templateVersion: 2, signedAt: "2026-01-01T00:00:00.000Z" },
  stripeAccountId: "acct_1",
  stripeCustomerId: "cus_1",
  stripePaymentMethodId: "pm_1",
  existingAttempts: [],
  jurisdiction: { country: "CA" as const, currency: "cad" as const },
};
const EIGHTY = {
  kind: "resolved" as const,
  amountCents: 8000,
  source: "service_price" as const,
  serviceName: "Electrolysis 60 min",
  durationMinutes: 60,
  customPricingNote: null,
};
const noop = async () => ({ ok: false as const, error: "not called" });

function render(saleTax: unknown): string {
  const html = renderToStaticMarkup(
    createElement(SessionPaymentPrepareCard, {
      sessionId: "sess-1",
      clientId: "client-1",
      eligibility: ELIGIBILITY,
      amountResult: EIGHTY,
      appointmentId: "appt-1",
      isOwner: true,
      saleTax,
      prepareAction: noop,
      executeAction: noop,
      sendReceiptAction: noop,
      refundAction: noop,
    } as never),
  );
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
}

describe("checkout shows the tax on the card payment", () => {
  it("shows $80.00 + $8.00 HST = $88.00 for an $80 visit at 10%", () => {
    expect(render({ kind: "taxed", label: "HST", rateMilliPct: 10000 })).toContain("Subtotal $80.00 CAD HST $8.00 CAD Card total $88.00 CAD");
  });

  it("shows zero tax on an assessed exempt service", () => {
    expect(render({ kind: "taxed", label: null, rateMilliPct: null })).toContain("Subtotal $80.00 CAD Tax $0.00 CAD Card total $80.00 CAD");
  });

  it("shows no tax line when tax is off", () => {
    const text = render({ kind: "off" });
    expect(text).not.toMatch(/Subtotal|Card total|HST|\$80\.00 \+/);
  });

  it("says why it cannot prepare a charge when the tax cannot be worked out", () => {
    expect(render({ kind: "refused", message: "Tax for this visit can't be worked out." })).toContain(
      "Tax for this visit can't be worked out.",
    );
  });
});
