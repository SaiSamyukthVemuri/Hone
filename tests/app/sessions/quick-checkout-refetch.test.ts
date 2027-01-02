import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const MODAL = read("components/quick-checkout-modal.tsx");
const CARD = read("components/session-payment-prepare-card.tsx");
describe("quick checkout: in-place advance after a successful action", () => {
  it("wraps ALL four payment actions with the refresh wrapper", () => {
    for (const a of [
      "prepareSessionPaymentChargeAction",
      "executeSessionPaymentChargeAction",
      "sendPaymentChargeReceiptAction",
      "refundPaymentChargeAttemptAction",
    ]) {
      expect(MODAL).toMatch(new RegExp(`withRefresh\\(${a}\\)`));
    }
  });
  it("re-resolves trusted context ONLY on a successful result", () => {
    expect(MODAL).toMatch(
      /const result = await action\(fd\);\s*\n\s*if \(result\.ok\) void fetchContext\(\{ silent: true \}\)/,
    );
  });
  it("the success refetch is SILENT: it does not tear down the visible card", () => {
    expect(MODAL).toMatch(/const silent = opts\?\.silent \?\? false/);
    const silentGuard =
      MODAL.match(/if \(!silent\) \{[\s\S]*?\n {4}\}/)?.[0] ?? "";
    expect(silentGuard).toMatch(/setLoading\(true\)/);
    expect(silentGuard).toMatch(/setCtx\(null\)/);
  });
  it("invokes the underlying action exactly once (the wrapper never retries)", () => {
    const wrapper =
      MODAL.match(/const withRefresh = useCallback\([\s\S]*?\[fetchContext\],\s*\);/)?.[0] ??
      "";
    const calls = wrapper.match(/await action\(fd\)/g) ?? [];
    expect(calls.length).toBe(1);
  });
});
describe("quick checkout fix is isolated to the modal", () => {
  it("does NOT thread a modal-specific refresh prop into the shared card", () => {
    expect(CARD).not.toMatch(/onMutated|onRefresh|refetchContext/);
    for (const action of [
      "prepareAction",
      "executeAction",
      "sendReceiptAction",
      "refundAction",
    ]) {
      expect(CARD).toMatch(new RegExp(`${action}[?]?:`));
      expect(CARD).not.toMatch(new RegExp(`${action}\\s*=\\s*\\w+\\(`));
    }
    const DOM_OR_LOCAL = new Set(["onChange", "onClick", "onSubmit", "onFeeChange", "onDraftObserved", "onWaiverSelected", "onAmountReopened", "onChargeFailed", "onReceiptStarted", "onAmountChange", "onReasonChange"]);
    const callerHooks = [
      ...new Set([...CARD.matchAll(/\bon[A-Z]\w*/g)].map((m) => m[0])),
    ]
      .filter((n) => !DOM_OR_LOCAL.has(n))
      .sort();
    expect(callerHooks).toEqual(["onRecorded", "onSettlementRecorded"]);
  });
});
