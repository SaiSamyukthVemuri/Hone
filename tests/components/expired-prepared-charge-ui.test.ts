import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

// Sam, 16 Dec 2026 (#2301): a prepared charge left unsent for 24 hours is
// shown to staff as Expired, with no way to charge it, and they are offered a
// fresh preparation instead.
vi.mock("@/app/(app)/calendar/[id]/manual-fee-actions", () => {
  const f = async () => ({ ok: false as const, error: "not called" });
  return {
    prepareManualFeeChargeAction: f, chargeManualFeeAttemptAction: f, cancelManualFeeChargeAttemptAction: f,
    sendFeeReceiptAction: f, refundFeeAttemptAction: f, closeDeclinedFeeAttemptAction: f,
  };
});
vi.mock("@/components/formatted-date-time", async () => {
  const react = await import("react");
  return { FormattedDateTime: (p: { iso: string | null }) => react.createElement("time", null, p.iso ?? "") };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("next/link", async () => {
  const react = await import("react");
  return { default: (props: { href: string; children?: ReactNode }) => react.createElement("a", { href: props.href }, props.children), useLinkStatus: () => ({ pending: false }) };
});
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ManualFeeChargeCard } = await import("@/app/(app)/calendar/[id]/ManualFeeChargeCard");
const { projectFeeEligibility } = await import("@/lib/billing/manual-fee-card-view");
const { SessionPaymentPrepareCard } = await import("@/components/session-payment-prepare-card");
const { sessionAttemptDisplayStatus, PREPARED_CHARGE_EXPIRED_REASON } = await import("@/lib/billing/prepared-charge-expiry-rule");

const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const chargeButton = /<button[^>]*>[^<]*Charge (no-show|late cancellation) fee/;

describe("cancellation and no-show fee card", () => {
  const CARD = { id: "pm-1", brand: "visa", last4: "4242", exp_month: 1, exp_year: 2030, status: "active" };
  const feeAttempt = (over: Record<string, unknown>) => ({
    id: "fa-1", charge_type: "late_cancel", status: "ready", amount_cents: 5000, currency: "cad",
    created_at: ago(HOUR), stripe_payment_intent_id: null, stripe_charge_id: null, charged_at: null,
    failed_at: null, failure_code: null, failure_message: null, cancelled_at: null, cancelled_reason: null,
    refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null,
    receipt_sent_at: null, updated_at: ago(HOUR), ...over,
  });
  const eligible = (attempts: unknown[]) => ({
    eligible: true as const, cardPaymentMethodId: "pm-1", cardAuthorizationSignatureId: "sig-1",
    policyAcknowledgementId: "ack-1", policySnapshotHash: "h", amountCents: 5000, currency: "cad",
    timingClassification: "practitioner_asserted",
    appointment: { id: "appt-1", status: "no_show", starts_at: "2026-11-01T09:00:00.000Z", cancelled_at: null, created_at: "2026-10-01T00:00:00.000Z", service_name: "Electrolysis" },
    client: { id: "c-1", name: "Test Client" }, card: CARD,
    cardAuthorization: { signature_id: "sig-1", signed_at: "2026-10-01T00:00:00.000Z" },
    policyAcknowledgement: { acknowledged_at: "2026-10-01T00:00:00.000Z" },
    existingAttempts: attempts,
  });
  const render = (attempts: unknown[]) => renderToStaticMarkup(createElement(ManualFeeChargeCard as never, {
    appointmentId: "appt-1",
    lateCancel: projectFeeEligibility(eligible(attempts) as never, new Date(), true),
    noShow: projectFeeEligibility({ eligible: false, blockingReasons: ["x"], existingAttempts: [], card: CARD } as never, new Date(), true),
  } as never));

  it("a ready fee prepared 24 hours ago shows Expired, no Charge button, and offers a new charge", () => {
    const html = render([feeAttempt({ created_at: ago(24 * HOUR) })]);
    expect(html).toContain("Expired");
    expect(html).not.toMatch(chargeButton);
    expect(html).toContain("Prepare a new charge");
  });
  it("a fee whose expiry was recorded also shows Expired", () => {
    const html = render([feeAttempt({ status: "cancelled", cancelled_at: ago(HOUR), cancelled_reason: PREPARED_CHARGE_EXPIRED_REASON, created_at: ago(30 * HOUR) })]);
    expect(html).toContain("Expired");
    expect(html).toContain("Prepare a new charge");
    expect(html).not.toMatch(chargeButton);
  });
  it("a fee prepared an hour ago can still be charged (control)", () => {
    const html = render([feeAttempt({})]);
    expect(html).toMatch(chargeButton);
    expect(html).not.toContain("Prepare a new charge");
  });
});

describe("session payment card", () => {
  const attempt = (over: Record<string, unknown>) => ({
    id: "att-1", status: "ready", amountCents: 12_000, currency: "cad", createdAt: ago(HOUR),
    stripePaymentIntentId: null, stripeChargeId: null, chargedAt: null, failedAt: null, failureCode: null,
    failureMessageSafe: null, receiptStatus: null, receiptSentAt: null, receiptEmailTo: null,
    receiptFailureCode: null, receiptFailureMessageSafe: null, refundStatus: null, refundAmountCents: null,
    refundedAt: null, stripeRefundId: null, refundFailureCode: null, refundFailureMessageSafe: null,
    cumulativeFullRefundVerified: false, ...over,
  });
  const render = (attempts: unknown[]) => renderToStaticMarkup(createElement(SessionPaymentPrepareCard, {
    sessionId: "sess-1", clientId: "client-1", isOwner: true,
    amountResult: { kind: "resolved", amountCents: 12_000, source: "service_price", serviceName: "Electrolysis", durationMinutes: 60, customPricingNote: null } as never,
    eligibility: {
      eligible: true, session: { id: "sess-1", modality: "electrolysis", startedAt: null, endedAt: null, pricePaidCents: null },
      appointment: { id: "appt-1", status: "completed", startsAt: null }, client: { id: "client-1", name: "Test Client" },
      card: { id: "card-1", brand: "visa", last4: "4242", expMonth: 12, expYear: 2030 },
      cardAuthorization: { signatureId: "sig-1", templateVersion: 2, signedAt: "2026-01-01T00:00:00.000Z" },
      stripeAccountId: "acct_1", stripeCustomerId: "cus_1", stripePaymentMethodId: "pm_1",
      existingAttempts: attempts, jurisdiction: { country: "CA", currency: "cad" },
    } as never,
    prepareAction: (async () => ({ ok: false, error: "x" })) as never, executeAction: (async () => ({ ok: false, error: "x" })) as never,
    sendReceiptAction: (async () => ({ ok: false, error: "x" })) as never, refundAction: (async () => ({ ok: false, error: "x" })) as never,
  } as never));

  it("an expired preparation shows Expired, no Run charge, and offers a new charge", () => {
    const html = render([attempt({ status: "expired", createdAt: ago(25 * HOUR) })]);
    expect(html).toContain("Expired");
    expect(html).not.toMatch(/<button[^>]*>\s*Run charge\s*<\/button>/);
    expect(html).toContain("Prepare a new charge");
  });
  it("a ready preparation an hour old still offers Run charge (control)", () => {
    const html = render([attempt({})]);
    expect(html).toMatch(/<button[^>]*>\s*Run charge\s*<\/button>/);
    expect(html).not.toContain("Prepare a new charge");
  });
});

describe("sessionAttemptDisplayStatus (server mapping for the session card)", () => {
  const now = Date.now();
  const at = (ms: number) => new Date(now - ms).toISOString();
  it.each([
    [{ status: "ready", created_at: at(24 * HOUR), cancelled_reason: null }, "expired"],
    [{ status: "ready", created_at: at(24 * HOUR - 60_000), cancelled_reason: null }, "ready"],
    [{ status: "cancelled", created_at: at(30 * HOUR), cancelled_reason: PREPARED_CHARGE_EXPIRED_REASON }, "expired"],
    [{ status: "cancelled", created_at: at(30 * HOUR), cancelled_reason: "Client paid cash" }, "cancelled"],
    [{ status: "pending_stripe", created_at: at(400 * HOUR), cancelled_reason: null }, "pending_stripe"],
  ])("%j -> %s", (row, expected) => expect(sessionAttemptDisplayStatus(row, now)).toBe(expected));
});
