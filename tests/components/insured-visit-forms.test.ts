// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const m = vi.hoisted(() => ({ split: vi.fn(), start: vi.fn(), ctx: vi.fn(), prepare: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({ getQuickCheckoutContextAction: m.ctx, openCheckoutChartAction: vi.fn(), getDashboardCheckoutQuoteAction: vi.fn(), getDashboardCheckoutStateAction: vi.fn() }));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: m.split, startSplitBillAction: m.start }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), supersedeAppointmentSettlementAction: vi.fn(), finishVisitAndWaiveFeeAction: vi.fn(),
}));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: vi.fn() }));
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/link-visit-actions", () => ({ linkChartToVisitAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({
  prepareSessionPaymentChargeAction: m.prepare, executeSessionPaymentChargeAction: vi.fn(), sendPaymentChargeReceiptAction: vi.fn(), refundPaymentChargeAttemptAction: vi.fn(), cancelReadySessionPaymentAction: vi.fn(),
}));

import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import { completedCheckoutRoute } from "@/components/completed-visit-checkout";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import { ChartInsuranceNote } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { createCheckoutFeeDraft, type CheckoutFeeDraft } from "@/components/checkout-fee-fields";
import type { VisitInsurance } from "@/lib/insurance/visit-insurance";

const APPT = "22222222-2222-4222-8222-222222222222";
const eligibility = {
  eligible: true, session: { id: "s1", modality: "electrolysis", startedAt: null, endedAt: null, pricePaidCents: null }, appointment: { id: APPT, status: "completed", startsAt: null },
  client: { id: "c1", name: "Synthetic client" }, card: { id: "k1", brand: "visa", last4: "4242", expMonth: 12, expYear: 2030 },
  cardAuthorization: { signatureId: "g1", templateVersion: 2, signedAt: "2026-01-01T00:00:00.000Z" }, stripeAccountId: "acct_1", stripeCustomerId: "cus_1", stripePaymentMethodId: "pm_1",
  existingAttempts: [] as unknown[], jurisdiction: { country: "US", currency: "usd" },
};
const amountResult = { kind: "resolved", amountCents: 20000, source: "service_price", serviceName: "Electrolysis", durationMinutes: 60, customPricingNote: null };
const settlement = { appointmentId: APPT, canRecord: true, settledMethod: null as string | null, settledId: null, settledAmountCents: null as number | null, settledQuotedCents: null, quotedAmountCents: 20000, currency: "usd", saleTax: null };
const context = () => ({ ok: true, isOwner: true, sessionId: "s1", clientId: "c1", clientName: "Synthetic client", appointment: { id: APPT, status: "completed", startsAt: null, serviceName: "Electrolysis" }, eligibility, amountResult, settlement });

let root: Root; let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  m.ctx.mockImplementation(async () => context());
  m.start.mockResolvedValue({ ok: false, code: "x", note: { tone: "blocked", message: "stopped here" }, state: null });
  host = document.body.appendChild(document.createElement("div")); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const q = (sel: string) => host.querySelector(sel);
const final = () => q('[data-testid="final-charge-input"]') as HTMLInputElement;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
async function modal(split: unknown, draft?: CheckoutFeeDraft) {
  if (split instanceof Error) m.split.mockRejectedValue(split); else m.split.mockResolvedValue(split);
  await act(async () => root.render(h(QuickCheckoutModal, { appointmentId: APPT, open: true, onClose: () => undefined, initialFeeDraft: draft })));
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
}
async function chart(insurance: VisitInsurance, over: Record<string, unknown> = {}) {
  await act(async () => root.render(h(SessionPaymentPrepareCard, {
    sessionId: "s1", clientId: "c1", eligibility, amountResult, isOwner: true, appointmentId: APPT, settlementQuotedAmountCents: 20000,
    insurance, insuranceNote: insurance ? h(ChartInsuranceNote, { insurance, currency: "usd" }) : null,
    prepareAction: m.prepare, executeAction: vi.fn(), sendReceiptAction: vi.fn(), refundAction: vi.fn(), ...over,
  } as never)));
}

const cardOwed = { settledMethod: "still_owes", settledId: "x", settledAmountCents: 20000 };

describe("checkout on an insured visit", () => {
  it("offers the client's part and no card form, even when the first step carried the full price over", async () => {
    await modal({ enabled: true, state: null, insurance: { copayCents: 3000 } }, createCheckoutFeeDraft(20000));
    expect(final()).toBeNull();
    expect(q('[data-testid="insurance-offer"]')!.textContent).toContain("Insurance pays part of this visit. The copay on file is $30.00 USD. Take only the client's part.");
  });
  it("keeps the visit's price and leaves the amount received empty, so a copay is never recorded as the whole price", async () => {
    await modal({ enabled: true, state: null, insurance: { copayCents: 3000 } }, createCheckoutFeeDraft(20000));
    await act(async () => ([...host.querySelectorAll("button, input[type=radio], [role=radio]")].find((b) => /cash/i.test(b.textContent || (b as HTMLInputElement).value || b.closest("label")?.textContent || "")) as HTMLElement).click());
    expect((q('[data-testid="checkout-final-fee"]') as HTMLInputElement).value).toBe("200.00");
    expect((q('[data-testid="settlement-amount"]') as HTMLInputElement).value).toBe("");
    expect(q('[data-testid="checkout-fee-reason"]')).toBeNull();
    expect(q('[data-testid="checkout-amount-due"]')).toBeNull();
  });
  it("starts the visit's bill at its booked price, not at the copay", async () => {
    await modal({ enabled: true, state: null, insurance: { copayCents: 3000 } });
    await act(async () => button("Take the client's part")!.click());
    expect(Object.fromEntries(m.start.mock.calls[0][0].entries())).toEqual({ appointment_id: APPT, reference_fee_cents: "20000" });
  });
  it.each([["the read failed", { enabled: false, state: null, insurance: "unreadable" }], ["the whole request failed", new Error("offline")]])("takes no payment and says why when %s", async (_n, split) => {
    await modal(split);
    expect(q('[data-testid="insurance-unreadable"][role="alert"]')!.textContent).toContain("Hone could not check whether insurance pays part of this visit, so payment can't be taken yet.");
    expect(host.querySelectorAll("input")).toHaveLength(0);
    m.split.mockResolvedValue({ enabled: false, state: null });
    await act(async () => button("Check again")!.click());
    for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
    expect(final().value).toBe("200.00");
  });
  it("always goes to the page that knows about insurance", () => {
    expect(completedCheckoutRoute(context() as never, { enabled: false, billed: false, insurance: true })).toEqual({ kind: "full" });
    expect(completedCheckoutRoute(context() as never, { enabled: false, billed: false, insurance: false }).kind).toBe("new");
  });
});

describe("the chart page on an insured visit", () => {
  it("says that insurance pays part, with no card form", async () => {
    await chart({ copayCents: 3000 });
    expect(final()).toBeNull();
    expect(q('[data-testid="insurance-offer"]')!.textContent).toContain("Insurance pays part of this visit. The copay on file is $30.00 USD.");
  });
  it("does not fill in what is still owed either", async () => {
    await chart({ copayCents: 3000 }, cardOwed);
    expect(final().value).toBe("");
  });
  it("still warns beside a card payment that was prepared before", async () => {
    const ready = { id: "a1", status: "ready", amountCents: 20000, currency: "usd", createdAt: "2026-12-24T10:00:00Z", refundStatus: null, stripeRefundStatus: null, refundAmountCents: null };
    await chart({ copayCents: 3000 }, { eligibility: { ...eligibility, existingAttempts: [ready] } });
    expect(q('[data-testid="insurance-offer"]')).not.toBeNull();
  });
  it.each([["nothing is recorded", {}], ["an amount is still owed", cardOwed]])("takes no payment when insurance could not be read and %s", async (_n, over) => {
    await chart("unreadable", over);
    expect(final()).toBeNull();
    expect(q('[data-testid="insurance-unreadable"]')).not.toBeNull();
    expect(host.querySelectorAll('input[inputmode="decimal"]')).toHaveLength(0);
  });
});

describe("a visit without insurance", () => {
  it("is filled in as before in checkout", async () => {
    await modal({ enabled: false, state: null });
    expect(final().value).toBe("200.00");
    expect(host.textContent).not.toMatch(/insurance pays|check whether insurance/i);
  });
  it("is filled in as before on the chart page", async () => {
    await chart(null);
    expect(final().value).toBe("200.00");
    expect(host.textContent).not.toMatch(/insurance pays|check whether insurance/i);
  });
});
