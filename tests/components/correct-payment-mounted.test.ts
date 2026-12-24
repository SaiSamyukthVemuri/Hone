// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const sent: Record<string, string>[] = [];
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({}));
vi.mock("@/app/(app)/visit-payment-actions", () => Object.fromEntries([
  "confirmTransferAction", "sendSplitCardReceiptAction", "prepareSplitCardPaymentAction", "refundCardPaymentAction", "recordExternalPaymentAction", "refundExternalPaymentAction",
  "runSplitCardPaymentAction", "voidTransferAction", "cancelSplitCardAttemptAction", "recheckCardRefundAction", "resolveRefundReviewAction", "markRefundReviewedAction",
].map((n) => [n, vi.fn()]).concat([["correctPaymentAction", vi.fn(async (fd: FormData) => {
  sent.push(Object.fromEntries(fd) as Record<string, string>);
  return { ok: true, code: "corrected", note: { tone: "ok", message: "Payment corrected." }, state: null };
})]])));
import { AppointmentSettlementControls } from "@/components/appointment-settlement-controls";
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = ""; sent.length = 0; });
// Sam, 24 Dec 2026: a $300 treatment, $100 recorded, then $100; the first was really $80.
const ledger = (over: Partial<VisitLedger> = {}): VisitLedger => ({
  bill: { id: "b1", totalCents: 20000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "x",
    opening: { id: "first", method: "paid_cash", amountCents: 10000, at: "2026-12-01T00:00:00Z", taxCents: 0 } },
  cards: [], refunds: [], externals: [{ kind: "external", id: "second", method: "paid_cash", amountCents: 10000, state: "confirmed", at: "2026-12-10T00:00:00Z", note: null }], ...over,
});
const mount = (l: VisitLedger) => {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root!.render(createElement(SplitVisitPayments, { appointmentId: "a", currency: "cad", country: "CA", state: { ledger: l, balance: visitBalance(l) }, onChanged: () => undefined })));
};
const button = (name: RegExp) => [...document.querySelectorAll("button")].find((b) => name.test(b.textContent ?? "") )!;
// The button rests for a moment after its words change, so a stray tap never saves.
const rest = () => act(async () => { await new Promise((r) => setTimeout(r, 750)); });
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };
const type = (label: string, value: string) => act(() => {
  const el = [...document.querySelectorAll("label")].find((x) => x.textContent!.startsWith(label))!.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

it("shows what is paid, what remains, what is collected now and what is left after", () => {
  mount(ledger());
  expect(document.body.textContent).toContain("Treatment total$300.00");
  expect(text("money-collected-label")).toBe("Already paid");
  expect(text("money-collected")).toContain("200.00");
  expect(text("split-collectable")).toContain("100.00");
  type("Amount (CAD)", "40");
  expect(text("split-after")).toMatch(/Collecting \$40\.00.* now\. Remaining balance after this payment: \$60\.00/);
  type("Amount (CAD)", "100.01");
  expect(text("split-after")).toBeNull();
  expect(button(/^Charge card/).disabled).toBe(true);
  type("Amount (CAD)", "0.49");
  expect(document.body.textContent).toContain("A card payment must be at least $0.50");
  expect(button(/^Charge card/).disabled).toBe(true);
});

it("corrects the first payment after a second one: says the new balance, needs a reason, sends it once", async () => {
  mount(ledger());
  await click(button(/^Correct payment$/));
  type("Amount the client really paid", "80.00");
  expect(text("split-correct-effect")).toMatch(/Remaining balance becomes \$120\.00/);
  const save = () => document.querySelector<HTMLButtonElement>('[data-testid="split-correct-save"]')!;
  expect(save().disabled).toBe(true);
  type("Reason", "Client handed over $80");
  await click(save());
  expect(sent).toHaveLength(0);
  await rest();
  await click(save());
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ payment_id: "first", amount_dollars: "80.00", method: "paid_cash", reason: "Client handed over $80" });
});

it("a payment entered twice is removed, and more than the visit costs cannot be sent", async () => {
  mount(ledger());
  await click(button(/^Correct payment$/));
  type("Amount the client really paid", "200.01");
  expect(document.body.textContent).toContain("That would count more than this visit costs.");
  await click(document.querySelector('[data-testid="split-correct-form"] input[type="checkbox"]')!);
  expect(text("split-correct-effect")).toMatch(/becomes \$200\.00/);
  type("Reason", "Entered twice");
  await rest();
  await click(document.querySelector('[data-testid="split-correct-save"]')!);
  expect(sent[0]).toMatchObject({ never_happened: "true" });
});

it("waits while a card payment is unfinished, and never offers a card payment or a refunded one", async () => {
  mount(ledger({ cards: [{ kind: "card", id: "c", amountCents: 1000, status: "ready", at: "x", platformFeeCents: null }] }));
  await click(button(/^Correct payment$/));
  expect(text("split-correct-blocked")).toMatch(/has not finished/);
  expect(document.querySelector('[data-testid="split-correct-save"]')).toBeNull();
});

it("keeps a corrected record in the history with its reason, and counts it in no total", () => {
  const l = ledger();
  l.bill!.opening!.corrected = [{ id: "old", method: "paid_cash", amountCents: 12000, at: "2026-11-30T00:00:00Z", reason: "Typed wrong" }];
  l.externals.push({ kind: "external", id: "v", method: "paid_cash", amountCents: 500, state: "voided", at: "2026-12-11T00:00:00Z", note: null, correctedReason: "Entered twice" });
  mount(l);
  expect(text("split-history")).toContain("Corrected, not counted: Typed wrong");
  expect(text("split-history")).toContain("Corrected, not counted: Entered twice");
  expect(text("money-collected")).toContain("200.00");
});

it("before any later payment, the recorded payment can be corrected from the balance and from a visit marked paid", async () => {
  mount(ledger({ externals: [], bill: { ...ledger().bill!, unsaved: true } }));
  await click(button(/^Correct payment$/));
  type("Amount the client really paid", "80");
  expect(text("split-correct-effect")).toMatch(/becomes \$220\.00/);
  act(() => root!.unmount()); document.body.innerHTML = "";
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const settled = (isOwner: boolean) => createElement(AppointmentSettlementControls, { appointmentId: "a", isOwner, settledMethod: "paid_cash", settledId: "s1", settledAmountCents: 30000, settledQuotedCents: 30000, currency: "cad" });
  act(() => root!.render(settled(false)));
  expect(button(/^Correct payment$/), "only the owner").toBeUndefined();
  act(() => root!.render(settled(true)));
  await click(button(/^Correct payment$/));
  type("Amount the client really paid", "80");
  expect(text("split-correct-effect")).toMatch(/becomes \$220\.00/);
  type("Reason", "Typed 300 for 80");
  await rest();
  await click(document.querySelector('[data-testid="split-correct-save"]')!);
  expect(sent.at(-1)).toMatchObject({ appointment_id: "a", payment_id: "s1", amount_dollars: "80", reason: "Typed 300 for 80" });
});

it("a waiting transfer has to be settled before a correction that needs its room", async () => {
  mount(ledger({ externals: [{ kind: "external", id: "t", method: "paid_e_transfer", amountCents: 20000, state: "pending_confirmation", at: "2026-12-10T00:00:00Z", note: null }] }));
  await click(button(/^Correct payment$/));
  type("Amount the client really paid", "110");
  type("Reason", "x");
  expect(document.body.textContent).toContain("A transfer of $200.00 CAD is waiting. Confirm or cancel it first.");
  expect(document.querySelector<HTMLButtonElement>('[data-testid="split-correct-save"]')!.disabled).toBe(true);
});
