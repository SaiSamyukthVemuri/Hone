// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VisitLedger } from "@/lib/billing/visit-payments-core";

const sent = vi.hoisted(() => ({ forms: [] as Array<Record<string, string>> }));
const keep = (fd: FormData) => sent.forms.push(Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  prepareSplitCardPaymentAction: vi.fn(), recordExternalPaymentAction: vi.fn(), runSplitCardPaymentAction: vi.fn(),
  confirmTransferAction: vi.fn(), sendSplitCardReceiptAction: vi.fn(), getSplitStateAction: vi.fn(async () => ({ enabled: true, state: null })),
  refundCardPaymentAction: vi.fn(), voidTransferAction: vi.fn(), cancelSplitCardAttemptAction: vi.fn(), recheckCardRefundAction: vi.fn(),
  resolveRefundReviewAction: vi.fn(), markRefundReviewedAction: vi.fn(),
  refundExternalPaymentAction: vi.fn(async (fd: FormData) => (keep(fd), { tone: "ok", message: "Recorded" })),
}));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SplitVisitPayments } = await import("@/components/split-visit-payments");
const { visitBalance } = await import("@/lib/billing/visit-payments-core");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  sent.forms.length = 0;
});

const ledger = (tax: VisitLedger["bill"] extends infer B ? B extends { tax?: infer T } ? T : never : never): VisitLedger => ({
  bill: { id: "b", totalCents: 8800, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "t", tax },
  cards: [],
  externals: [{ kind: "external", id: "e1", method: "paid_cash", amountCents: 8800, state: "confirmed", at: "t", note: null }],
  refunds: [],
} as unknown as VisitLedger);
const TAXED = { saleTotalCents: 8800, saleTaxCents: 800, liveTotalCents: 8800, liveTaxCents: 800, label: "HST" };

async function renderBill(l: VisitLedger) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(SplitVisitPayments as never, {
      appointmentId: "a", currency: "cad", country: "CA", state: { ledger: l, balance: visitBalance(l) }, onChanged: () => undefined,
    } as never));
  });
}
async function mount(l: VisitLedger) {
  await renderBill(l);
  const opener = [...document.querySelectorAll("button")].find((b) => b.textContent === "Refund or reduce a payment")!;
  await act(async () => opener.click());
}
const form = () => document.querySelector('[data-testid="split-refund-form"]') as HTMLElement;
async function type(label: string, value: string) {
  const input = [...form().querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))!.querySelector("input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function reduce() {
  const radio = [...form().querySelectorAll('input[type="radio"]')][1] as HTMLInputElement;
  await act(async () => radio.click());
}
const breakdown = () => document.querySelector('[data-testid="split-refund-tax-breakdown"]')?.textContent ?? null;
const submit = () => [...form().querySelectorAll("button")].at(-1) as HTMLButtonElement;

describe("split checkout uses the saved bill", () => {
  it("shows the reduced subtotal and tax separately from the balance still owed", async () => {
    const l = ledger({ ...TAXED, liveTotalCents: 7700, liveTaxCents: 700 });
    await renderBill({ ...l, bill: { ...l.bill!, totalCents: 7700 },
      externals: [{ ...l.externals[0], amountCents: 2000 }] });
    const summary = host!.querySelector('[data-testid="split-balance"]')!.textContent;
    expect(summary).toContain("Subtotal$70.00 CADHST$7.00 CADBill total$77.00 CAD");
    expect(summary).toContain("Balance due$57.00 CAD");
  });

  it("shows an explicit zero for a bill saved without tax", async () => {
    const l = ledger({ ...TAXED, liveTaxCents: 0, saleTaxCents: 0, label: null });
    await renderBill({ ...l, externals: [] });
    expect(host!.textContent).toContain("Tax$0.00 CADBill total$88.00 CAD");
  });

  it("does not invent a tax line for a legacy bill", async () => {
    const l = ledger(TAXED);
    await renderBill({ ...l, bill: { ...l.bill!, tax: null } });
    expect(host!.querySelector('[data-testid="split-balance"]')!.textContent).not.toContain("Tax");
  });
});

describe("the refund form shows the tax breakdown before the owner confirms", () => {
  it("$11 off an $88 bill: $10.00 + $1.00 HST reversed, leaving $70.00 + $7.00 HST = $77.00", async () => {
    await mount(ledger(TAXED));
    await reduce();
    await type("Refund amount", "11.00");
    await type("Reason", "Synthetic reason");
    expect(breakdown()).toBe("Refund $11.00 CAD: $10.00 CAD + $1.00 CAD HST reversed. The bill becomes $70.00 CAD + $7.00 CAD HST = $77.00 CAD.");
    expect(submit().disabled).toBe(false);
  });

  it("a payment reversal says the price and its tax stay, and no tax is reversed", async () => {
    await mount(ledger(TAXED));
    await type("Refund amount", "11.00");
    expect(breakdown()).toBeNull();
    expect(submit().disabled).toBe(true);
    const reversal = form().querySelector<HTMLInputElement>('input[name="refund-kind"]')!;
    await act(async () => reversal.click());
    expect(breakdown()).toBe("The price stays $88.00 CAD, including $8.00 CAD HST. No tax is reversed.");
  });

  it("a reduction larger than the bill is explained and cannot be sent", async () => {
    await mount(ledger({ ...TAXED, liveTotalCents: 7700, liveTaxCents: 700 }));
    await reduce();
    await type("Refund amount", "78.00");
    await type("Reason", "Synthetic reason");
    expect(breakdown()).toBe("A price reduction can be at most $77.00 CAD, the bill including HST.");
    expect(submit().disabled).toBe(true);
  });

  it("an untaxed bill shows no tax line", async () => {
    await mount(ledger(null));
    await reduce();
    await type("Refund amount", "11.00");
    expect(breakdown()).toBeNull();
  });
});
