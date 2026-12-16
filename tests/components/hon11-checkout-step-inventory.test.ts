import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
const ENTRY = "components/checkout-button.tsx";
const MODAL = "components/quick-checkout-modal.tsx";
const CARD = "components/session-payment-prepare-card.tsx";
const PICKER = "components/checkout-method-picker.tsx";
const SETTLE = "components/appointment-settlement-controls.tsx";
const DRAWER = "app/(app)/calendar/QuickBookDrawer.tsx";
type Step = { path: "card" | "external"; kind: "tap" | "value"; mandatory: boolean; what: string; file: string; marker: string };
const STEPS: Step[] = [
  { path: "card", kind: "tap", mandatory: true, what: "Checkout (opens the modal)", file: ENTRY, marker: 'data-testid="checkout-button"' },
  { path: "card", kind: "tap", mandatory: true, what: "Checkout with Stripe (creates the attempt; no charge)", file: CARD, marker: "Checkout with Stripe" },
  { path: "card", kind: "value", mandatory: false, what: "Final charge (prefilled with the booked price)", file: CARD, marker: 'data-testid="final-charge-input"' },
  { path: "card", kind: "value", mandatory: false, what: "Internal note", file: CARD, marker: 'name="internal_note"' },
  { path: "card", kind: "tap", mandatory: true, what: "Run charge (arms the confirmation)", file: CARD, marker: '"Run charge"' },
  { path: "card", kind: "tap", mandatory: true, what: "Confirm Stripe charge", file: CARD, marker: "Confirm Stripe charge" },
  { path: "card", kind: "tap", mandatory: false, what: "Change amount (cancels the prepared attempt, back to Final charge)", file: CARD, marker: 'data-testid="ready-change-amount"' },
  { path: "card", kind: "tap", mandatory: false, what: "Send receipt", file: CARD, marker: '"Send receipt"' },
  { path: "card", kind: "tap", mandatory: true, what: "Close the modal", file: MODAL, marker: 'data-testid="quick-checkout-close"' },
  { path: "external", kind: "tap", mandatory: true, what: "Checkout (opens the modal)", file: ENTRY, marker: 'data-testid="checkout-button"' },
  { path: "external", kind: "tap", mandatory: true, what: "Choose the method (cash, e-transfer, another way, still owes; owner also waive)", file: PICKER, marker: "data-testid={`settlement-open-${option}`}" },
  { path: "external", kind: "value", mandatory: false, what: "Amount (prefilled with the booked price)", file: SETTLE, marker: 'data-testid="settlement-amount"' },
  { path: "external", kind: "value", mandatory: false, what: "Note", file: SETTLE, marker: 'data-testid="settlement-note"' },
  { path: "external", kind: "tap", mandatory: true, what: "Record (confirms the attestation)", file: SETTLE, marker: "data-testid={`settlement-confirm-${open}`}" },
  { path: "external", kind: "tap", mandatory: true, what: "Close the modal", file: MODAL, marker: 'data-testid="quick-checkout-close"' },
];
const count = (p: Step["path"], kind: Step["kind"], mandatory: boolean) =>
  STEPS.filter((s) => s.path === p && s.kind === kind && s.mandatory === mandatory).length;
describe("HON-11 checkout step inventory", () => {
  it("every inventoried step still exists in the source it names", () => {
    for (const s of STEPS) {
      expect(read(s.file), `${s.path}: ${s.what}`).toContain(s.marker);
    }
  });
  it("the shortest card path is 5 taps and no required value; external is 4 taps and no required value", () => {
    expect(count("card", "tap", true)).toBe(5);
    expect(count("card", "value", true)).toBe(0);
    expect(count("external", "tap", true)).toBe(4);
    expect(count("external", "value", true)).toBe(0);
  });
  it("settlement offers four practitioner methods plus owner-only waive, and the amount is prefilled", () => {
    const src = read(SETTLE);
    expect(src).toContain("<CheckoutMethodPicker");
    expect(read(PICKER)).toContain('isOwner ? [...PRACTITIONER_METHODS, "waived"] : [...PRACTITIONER_METHODS]');
    expect(src).toContain("((saleTax ? taxedTotalCents(defaultAmountCents, saleTax) : defaultAmountCents) / 100).toFixed(2)");
    expect(read("lib/billing/settlement-types.ts")).toMatch(/PRACTITIONER_METHODS = \[\s*"paid_e_transfer",\s*"paid_cash",\s*"paid_other_external",\s*"still_owes",\s*\] as const/);
  });
  it("the modal stays open after a recorded outcome or a charge: closing is its own tap", () => {
    const src = read(MODAL);
    expect(src).not.toMatch(/onRecorded=\{[^}]*onClose/);
    expect(src).not.toMatch(/withRefresh[\s\S]{0,300}onClose\(\)/);
  });
  it("rebooking is NOT part of the checkout flow today: no rebook link in the modal, card or settlement controls", () => {
    for (const f of [MODAL, CARD, SETTLE, ENTRY]) {
      expect(read(f).toLowerCase(), f).not.toMatch(/rebook|quickbook|book again/);
    }
    expect(read(DRAWER)).toContain("Rebook last service?");
    expect(read(DRAWER)).toContain("Book appointment");
  });
  it("HON-206: Confirm is its own control, never the Run charge button relabelled", () => {
    const src = read(CARD);
    expect(src).not.toMatch(/confirmExecute\s*\?\s*`Confirm Stripe charge/);
    expect(src).toContain('data-testid="ready-confirm-charge"');
    expect(src).toContain('data-testid="ready-amount-line"');
  });
  it("HON-206: the dashboard Finish-visit label names the final fee", () => {
    expect(read("components/dashboard-checkout-entry.tsx")).toMatch(/`Finish visit and review card charge · \$\{formatMoney\(dueCents, currency\)\}`/);
  });
});
