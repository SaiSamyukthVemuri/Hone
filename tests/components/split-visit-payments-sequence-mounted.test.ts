// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const S = {
  prepareIds: [] as string[],
  runOutcomes: [] as Array<"unknown" | "succeeded">,
  attempts: 0,
  lose: false,
  cash: new Map<string, string>(), refunds: new Map<string, string>(), prepared: new Map<string, string>(), sids: [] as string[],
  refundForms: [] as Record<string, string>[], decisions: [] as Record<string, string>[], cardAnswer: null as null | Record<string, unknown>,
};
const answer = (code: string, ok: boolean) => ({ ok, code, note: { tone: ok ? "ok" : "blocked", message: code }, state: null, id: "row" });
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  prepareSplitCardPaymentAction: vi.fn(async (fd: FormData) => {
    const sid = String(fd.get("submission_id"));
    S.prepareIds.push(sid);
    if (!S.prepared.has(sid)) { S.attempts += 1; S.prepared.set(sid, `att-${S.attempts}`); }
    if (S.lose) { S.lose = false; throw new Error("connection dropped after the commit"); }
    return { ok: true, attemptId: S.prepared.get(sid)!, currency: "cad", amountCents: 5000 };
  }),
  recordExternalPaymentAction: vi.fn(async (fd: FormData) => {
    const sid = String(fd.get("submission_id")); S.sids.push(sid);
    const had = S.cash.has(sid); if (!had) S.cash.set(sid, String(fd.get("method")));
    if (S.lose) { S.lose = false; return answer("unavailable", false); }
    return answer(had ? "already_recorded" : "recorded", true);
  }),
  refundExternalPaymentAction: vi.fn(async (fd: FormData) => {
    const sid = String(fd.get("submission_id")); S.sids.push(sid); S.refundForms.push(Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])));
    const had = S.refunds.has(sid); if (!had) S.refunds.set(sid, String(fd.get("kind")));
    if (S.lose) { S.lose = false; return answer("unavailable", false); }
    return answer(had ? "already_requested" : "requested", true);
  }),
  runSplitCardPaymentAction: vi.fn(async () => ({ outcome: S.runOutcomes.shift() ?? "succeeded", state: null })),
  confirmTransferAction: vi.fn(), sendSplitCardReceiptAction: vi.fn(),
  refundCardPaymentAction: vi.fn(async (fd: FormData) => { S.sids.push(String(fd.get("submission_id"))); return S.cardAnswer ?? { ...answer("requested", false), refundId: "rf-1", checking: false }; }),
  voidTransferAction: vi.fn(), cancelSplitCardAttemptAction: vi.fn(), recheckCardRefundAction: vi.fn(),
  resolveRefundReviewAction: vi.fn(),
  decideReversalAction: vi.fn(async (fd: FormData) => { S.decisions.push(Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]))); return answer("decided", true); }),
}));
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";
import type { SplitState } from "@/app/(app)/visit-payment-actions";
const ledgerOf = (cards: VisitLedger["cards"]): VisitLedger => ({
  bill: { id: "b1", totalCents: 10000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-11-27T00:00:00Z" },
  cards, externals: [], refunds: [],
});
const card = (id: string, status: string) => ({ kind: "card" as const, id, amountCents: 5000, status, at: "2026-11-27T00:00:00Z", platformFeeCents: null });
const stateOf = (l: VisitLedger): SplitState => ({ ledger: l, balance: visitBalance(l) });
let root: Root | null = null;
let host: HTMLElement | null = null;
let setState: ((s: SplitState) => void) | null = null;
function Host({ initial }: { initial: SplitState }) {
  const [state, set] = useState(initial);
  setState = set;
  return createElement(SplitVisitPayments, { appointmentId: "22222222-2222-4222-8222-222222222222", currency: "cad", state, onChanged: (n: SplitState | null) => { if (n) set(n); } });
}
const mount = (initial: SplitState) => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root!.render(createElement(Host, { initial })));
};
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const type = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const amountInput = () => host!.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
const button = (re: RegExp) => [...host!.querySelectorAll("button")].find((b) => re.test(b.textContent ?? ""))!;
async function chargeFifty() {
  type(amountInput(), "50.00");
  await act(async () => { button(/Charge card/).dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
}
beforeEach(() => {
  vi.useFakeTimers();
  S.prepareIds = []; S.runOutcomes = []; S.attempts = 0; S.lose = false; S.cash.clear(); S.refunds.clear(); S.prepared.clear(); S.sids = []; S.refundForms = []; S.decisions = []; S.cardAnswer = null;
});
afterEach(() => {
  act(() => root?.unmount()); host?.remove(); root = null; host = null; setState = null;
  vi.useRealTimers();
});
describe("the $50 + $50 sequence after an unknown outcome", () => {
  it("settled by the POLL: the second $50 is a new command", async () => {
    S.runOutcomes = ["unknown", "succeeded"];
    mount(stateOf(ledgerOf([])));
    await chargeFifty();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(host!.querySelector('[data-testid="split-note"]')?.textContent).toMatch(/Card payment received/);
    act(() => setState!(stateOf(ledgerOf([card("att-1", "succeeded")]))));
    await chargeFifty();
    expect(S.prepareIds).toHaveLength(2);
    expect(S.prepareIds[1]).not.toBe(S.prepareIds[0]);
  });
  it("settled by the MANUAL status check: the second $50 is a new command (not 'success' with nothing collected)", async () => {
    S.runOutcomes = Array.from({ length: 40 }, () => "unknown" as const);
    mount(stateOf(ledgerOf([])));
    await chargeFifty();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100 * 41); });
    S.runOutcomes = ["succeeded"];
    await act(async () => { button(/Check payment status again/).dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(host!.querySelector('[data-testid="split-note"]')?.textContent).toMatch(/Card payment received/);
    act(() => setState!(stateOf(ledgerOf([card("att-1", "succeeded")]))));
    await chargeFifty();
    expect(S.prepareIds).toHaveLength(2);
    expect(S.prepareIds[1]).not.toBe(S.prepareIds[0]);
  });
  it("settled by the LEDGER (restore effect, then settle): the second $50 is a new command", async () => {
    S.runOutcomes = ["unknown", "unknown"];
    mount(stateOf(ledgerOf([])));
    await chargeFifty();
    act(() => setState!(stateOf(ledgerOf([card("att-1", "pending_stripe")]))));
    await flush();
    act(() => setState!(stateOf(ledgerOf([card("att-1", "succeeded")]))));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    await chargeFifty();
    expect(S.prepareIds).toHaveLength(2);
    expect(S.prepareIds[1]).not.toBe(S.prepareIds[0]);
  });
  it("control: while the first answer is still unknown, a retry of the SAME charge keeps the id", async () => {
    S.runOutcomes = ["unknown", "unknown"];
    mount(stateOf(ledgerOf([])));
    await chargeFifty();
    expect(S.prepareIds).toHaveLength(1);
  });
});
describe("a lost answer after the commit keeps the id: exactly one row", () => {
  const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); };
  const pick = async (label: RegExp) => { const l = [...host!.querySelectorAll("label")].find((x) => label.test(x.textContent ?? ""))!; await click(l.querySelector("input")!); };
  it.each([["cash", /^Cash$/, /Record cash received/], ["transfer", /^E-transfer$/, /Record transfer/]] as const)("%s", async (_n, tenderLabel, submit) => {
    mount(stateOf(ledgerOf([])));
    await pick(tenderLabel);
    type(amountInput(), "50.00");
    S.lose = true;
    await click(button(submit));
    expect(S.cash.size).toBe(1);
    await click(button(submit));
    expect(S.sids).toHaveLength(2);
    expect(S.sids[1]).toBe(S.sids[0]);
    expect(S.cash.size).toBe(1);
  });
  it.each([["external refund", /Return the payment/], ["price reduction", /Reduce the price/]] as const)("%s", async (_n, kindLabel) => {
    const ext = { kind: "external" as const, id: "ex-1", method: "paid_cash" as const, amountCents: 5000, state: "confirmed" as const, at: "2026-11-27T00:00:00Z", note: null };
    mount(stateOf({ ...ledgerOf([]), externals: [ext] }));
    await click(button(/Refund or reduce a payment/));
    await pick(kindLabel);
    if (kindLabel.source.includes("Return")) { await pick(/^The client\./); await pick(/client will owe/); }
    const [refundAmount, reason] = [...host!.querySelectorAll<HTMLInputElement>('[data-testid="split-refund-form"] input:not([type="radio"])')];
    type(refundAmount, "20.00"); type(reason, "Customer asked for it back");
    S.lose = true;
    await click(button(/Record \$20\.00/));
    expect(S.refunds.size).toBe(1);
    await click(button(/Record \$20\.00/));
    expect(S.sids).toHaveLength(2);
    expect(S.sids[1]).toBe(S.sids[0]);
    expect(S.refunds.size).toBe(1);
  });
  it("cash answer lost, then an UNRELATED refund appears and clears: the retry still reuses the id (no second row)", async () => {
    mount(stateOf(ledgerOf([])));
    await pick(/^Cash$/);
    type(amountInput(), "50.00");
    S.lose = true;
    await click(button(/Record cash received/));
    const pending = { id: "rf-9", amountCents: 1000, kind: "payment_reversal" as const, status: "pending_stripe" as const };
    act(() => setState!(stateOf({ ...ledgerOf([]), refunds: [pending as never] })));
    await flush();
    act(() => setState!(stateOf(ledgerOf([]))));
    await flush();
    await click(button(/Record cash received/));
    expect(S.sids).toHaveLength(2);
    expect(S.sids[1]).toBe(S.sids[0]);
    expect(S.cash.size).toBe(1);
  });
  it("card prepare: the answer is lost after the attempt was created; the retry returns the same attempt", async () => {
    S.runOutcomes = ["succeeded"];
    mount(stateOf(ledgerOf([])));
    type(amountInput(), "50.00");
    S.lose = true;
    await act(async () => { button(/Charge card/).dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(S.attempts).toBe(1);
    await act(async () => { button(/Charge card/).dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(S.prepareIds).toHaveLength(2);
    expect(S.prepareIds[1]).toBe(S.prepareIds[0]);
    expect(S.attempts).toBe(1);
  });
  it("a BLOCKED card refund (code requested, ok:false: a pending row exists, Stripe was not asked) keeps its id", async () => {
    mount(stateOf(ledgerOf([card("att-1", "succeeded")])));
    await click(button(/Refund or reduce a payment/));
    await pick(/Return the payment/);
    await pick(/^The client\./);
    await pick(/client will owe/);
    const [refundAmount, reason] = [...host!.querySelectorAll<HTMLInputElement>('[data-testid="split-refund-form"] input:not([type="radio"])')];
    type(refundAmount, "20.00"); type(reason, "Customer asked for it back");
    await click(button(/Record \$20\.00/));
    await click(button(/Record \$20\.00/));
    expect(S.sids).toHaveLength(2);
    expect(S.sids[1]).toBe(S.sids[0]);
  });  it("LIABILITY RULE (Sam, 12 Dec 2026): the payer defaults to Not sure, which records the reversal without making the client owe it", async () => {
    const ext = { kind: "external" as const, id: "ex-1", method: "paid_cash" as const, amountCents: 5000, state: "confirmed" as const, at: "2026-11-27T00:00:00Z", note: null };
    mount(stateOf({ ...ledgerOf([]), externals: [ext] }));
    await click(button(/Refund or reduce a payment/));
    const [refundAmount, reason] = [...host!.querySelectorAll<HTMLInputElement>('[data-testid="split-refund-form"] input:not([type="radio"])')];
    type(refundAmount, "20.00"); type(reason, "Customer asked for it back");
    await pick(/Return the payment/);
    expect([...host!.querySelectorAll<HTMLInputElement>('input[name="refund-payer"]')].filter((r) => r.checked).map((r) => r.value)).toEqual(["unknown"]);
    expect(host!.querySelector('[data-testid="split-refund-reopen-confirm"]')).toBeNull();
    expect(host!.querySelector('[data-testid="split-refund-effect"]')?.textContent).toMatch(/The client's balance does not change/);
    await pick(/^An insurer\./);
    expect(host!.querySelector('[data-testid="split-refund-effect"]')?.textContent).toBe("Refund $20.00 CAD back to the insurer (cash). The client's balance does not change. $20.00 CAD waits under Returned money to reconcile until you decide who owes it.");
    await pick(/^Not sure\./);
    await click(button(/Record \$20\.00/));
    expect(S.refundForms).toHaveLength(1);
    expect(S.refundForms[0]).toMatchObject({ kind: "payment_reversal", payer: "unknown", confirm_reopen: "" });
  });
  it("DEFAULT PAYER (Sam, 12 Dec 2026): a card and a transfer both start at Not sure; picking another payment drops a payer chosen for the last one", async () => {
    const ext = { kind: "external" as const, id: "ex-1", method: "paid_e_transfer" as const, amountCents: 5000, state: "confirmed" as const, at: "2026-11-27T00:00:00Z", note: null };
    mount(stateOf({ ...ledgerOf([card("att-1", "succeeded")]), externals: [ext] }));
    await click(button(/Refund or reduce a payment/));
    await pick(/Return the payment/);
    const checked = () => [...host!.querySelectorAll<HTMLInputElement>('input[name="refund-payer"]')].filter((r) => r.checked).map((r) => r.value);
    expect(checked()).toEqual(["unknown"]);
    await pick(/^The client\./);
    expect(checked()).toEqual(["client"]);
    const select = host!.querySelector<HTMLSelectElement>('[data-testid="split-refund-form"] select')!;
    await act(async () => { select.value = "ex-1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(checked()).toEqual(["unknown"]);
    expect(host!.querySelector('[data-testid="split-refund-reopen-confirm"]')).toBeNull();
  });
  it("Codex P2: a card refund still being checked keeps the warning that the client-payer decision may not have saved", async () => {
    const msg = "Checking refund status. Who owes it may not have been saved. Check Returned money to reconcile on this visit.";
    S.cardAnswer = { ok: true, code: "reversal_undecided", note: { tone: "info", message: msg }, state: null, id: "rf-1", refundId: "rf-1", checking: true };
    mount(stateOf(ledgerOf([card("att-1", "succeeded")])));
    await click(button(/Refund or reduce a payment/));
    await pick(/Return the payment/);
    await pick(/^The client\./);
    await pick(/client will owe/);
    const [refundAmount, reason] = [...host!.querySelectorAll<HTMLInputElement>('[data-testid="split-refund-form"] input:not([type="radio"])')];
    type(refundAmount, "20.00"); type(reason, "Customer asked for it back");
    await click(button(/Record \$20\.00/));
    expect(host!.querySelector('[data-testid="split-note"]')?.textContent).toBe(msg);
  });
  it("owner reconciliation: an open reversal shows under Returned money to reconcile; The client owes it needs the confirmation", async () => {
    const ext = { kind: "external" as const, id: "ex-1", method: "paid_cash" as const, amountCents: 10000, state: "confirmed" as const, at: "2026-11-27T00:00:00Z", note: null };
    const rev = (id: string, reversalDecision: string) => ({ id, amountCents: 4000, kind: "payment_reversal", status: "succeeded", attemptId: null, externalPaymentId: "ex-1", reason: "r", at: "t", platformFeeReturnedCents: null, reversalDecision });
    mount(stateOf({ ...ledgerOf([]), externals: [ext], refunds: [rev("rv-1", "payer_unknown"), rev("rv-2", "paid_by_insurer"), rev("rv-3", "client_owes"), rev("rv-4", "client_does_not_owe")] as never }));
    const panels = [...host!.querySelectorAll('[data-testid="split-reconcile"]')];
    expect(panels.map((p) => p.querySelector("p")?.textContent)).toEqual([
      "$40.00 CAD returned, payer not recorded: not in the client's balance", "$40.00 CAD returned to an insurer: not in the client's balance",
    ]);
    const owes = panels[0].querySelector<HTMLButtonElement>('[data-testid="split-reconcile-client-owes"]')!;
    expect(owes.disabled).toBe(true);
    await click(panels[0].querySelector('[data-testid="split-reconcile-not-client"]')!);
    await click(panels[1].querySelector('input[type="checkbox"]')!);
    await click(panels[1].querySelector('[data-testid="split-reconcile-client-owes"]')!);
    expect(S.decisions).toEqual([
      expect.objectContaining({ refund_id: "rv-1", decision: "client_does_not_owe", confirm_reopen: "" }),
      expect.objectContaining({ refund_id: "rv-2", decision: "client_owes", confirm_reopen: "yes" }),
    ]);
    expect(panels[0].querySelector('[data-testid="split-reconcile-insurer"]')?.textContent).toBe("An insurer paid it");
    expect(panels[1].querySelector('[data-testid="split-reconcile-insurer"]')).toBeNull();
    await click(panels[0].querySelector('[data-testid="split-reconcile-insurer"]')!);
    expect(S.decisions.at(-1)).toEqual(expect.objectContaining({ refund_id: "rv-1", decision: "paid_by_insurer", confirm_reopen: "" }));
  });
  it("PRODUCT RULE (Sam, 12 Dec 2026): no kind is preselected, and a client-paid reversal is recorded only after the owner confirms the amount is owed again", async () => {
    const ext = { kind: "external" as const, id: "ex-1", method: "paid_cash" as const, amountCents: 5000, state: "confirmed" as const, at: "2026-11-27T00:00:00Z", note: null };
    mount(stateOf({ ...ledgerOf([]), externals: [ext] }));
    await click(button(/Refund or reduce a payment/));
    expect([...host!.querySelectorAll<HTMLInputElement>('input[name="refund-kind"]')].some((r) => r.checked)).toBe(false);
    const [refundAmount, reason] = [...host!.querySelectorAll<HTMLInputElement>('[data-testid="split-refund-form"] input:not([type="radio"])')];
    type(refundAmount, "20.00"); type(reason, "Customer asked for it back");
    expect((button(/Record refund/) as HTMLButtonElement).disabled).toBe(true);
    await pick(/Return the payment/);
    await pick(/^The client\./);
    expect(host!.querySelector('[data-testid="split-refund-reopen-confirm"]')?.textContent).toBe("I confirm the client will owe $20.00 CAD again for this visit once the refund succeeds.");
    expect((button(/Record \$20\.00/) as HTMLButtonElement).disabled).toBe(true);
    await click(button(/Record \$20\.00/));
    expect(S.refunds.size).toBe(0);
    await pick(/client will owe/);
    expect((button(/Record \$20\.00/) as HTMLButtonElement).disabled).toBe(false);
    await click(button(/Record \$20\.00/));
    expect(S.refunds.size).toBe(1);
    expect(S.refundForms[0]).toMatchObject({ kind: "payment_reversal", payer: "client", confirm_reopen: "yes" });
  });
});
