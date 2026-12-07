// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The REAL SplitVisitPayments, mounted with a card attempt that is still unresolved (pending_stripe), so the panel restores it and runs its check loop on mount.
// Only the server actions are stood in for. Two lifecycle facts: a CLOSED panel stops polling at once, and a panel mounted under React Strict Mode's mount, cleanup, mount
// pass still polls (the cleanup that retires the first loop must also let the second mount start its own).
const S = { outcomes: [] as Array<"unknown" | "succeeded">, calls: 0 };
vi.mock("@/app/(app)/visit-payment-actions", () => ({
  runSplitCardPaymentAction: vi.fn(async () => { S.calls += 1; return { outcome: S.outcomes.shift() ?? "unknown", state: null }; }),
  prepareSplitCardPaymentAction: vi.fn(), recordExternalPaymentAction: vi.fn(), refundExternalPaymentAction: vi.fn(), confirmTransferAction: vi.fn(),
  sendSplitCardReceiptAction: vi.fn(), refundCardPaymentAction: vi.fn(), voidTransferAction: vi.fn(), cancelSplitCardAttemptAction: vi.fn(),
  recheckCardRefundAction: vi.fn(), resolveRefundReviewAction: vi.fn(),
}));

import { SplitVisitPayments } from "@/components/split-visit-payments";
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";
import type { SplitState } from "@/app/(app)/visit-payment-actions";

const POLL_MS = 3000;
const ledger: VisitLedger = {
  bill: { id: "b1", totalCents: 10000, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-11-27T00:00:00Z" },
  cards: [{ kind: "card" as const, id: "att-1", amountCents: 5000, status: "pending_stripe", at: "2026-11-27T00:00:00Z", platformFeeCents: null }],
  externals: [], refunds: [],
};
const initial: SplitState = { ledger, balance: visitBalance(ledger) };

let root: Root | null = null;
let host: HTMLElement | null = null;
function Host() {
  const [state, set] = useState(initial);
  return createElement(SplitVisitPayments, { appointmentId: "22222222-2222-4222-8222-222222222222", currency: "cad", state, onChanged: (n: SplitState | null) => { if (n) set(n); } });
}
const mount = (strict: boolean) => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  act(() => root!.render(strict ? createElement(StrictMode, null, createElement(Host)) : createElement(Host)));
};
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

beforeEach(() => { vi.useFakeTimers(); S.outcomes = []; S.calls = 0; });
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; vi.useRealTimers(); });

describe("the check loop for an unresolved card attempt", () => {
  it("(a) stops when the panel is closed: no more server calls however long it waits", async () => {
    mount(false);
    await flush();
    expect(S.calls).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS + 100); });
    expect(S.calls, "setup: while open it keeps polling").toBeGreaterThan(1);
    act(() => root!.unmount()); root = null;
    const before = S.calls;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS * 6); });
    expect(S.calls).toBe(before);
  });

  it("(b) under React Strict Mode it still polls, and a settled answer reaches the panel", async () => {
    S.outcomes = ["unknown", "unknown", "succeeded"];
    mount(true);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS * 3); });
    expect(S.calls, "polling continued after the Strict Mode cleanup").toBeGreaterThanOrEqual(3);
    expect(host!.querySelector('[data-testid="split-note"]')?.textContent).toMatch(/Card payment received/);
  });
});
