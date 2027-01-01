import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/quick-checkout-actions", () => ({}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({}));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({}));
import { staffReceiptHrefFor } from "@/components/quick-checkout-modal";

const MODAL = readFileSync("components/quick-checkout-modal.tsx", "utf8");

describe("the card checkout links a successful charge to its staff receipt (#2259 route)", () => {
  it("the owner gets the client's receipt page for the charge", () => {
    const href = staffReceiptHrefFor({ isOwner: true, clientId: "client-1" });
    expect(href?.({ kind: "card_charge", attemptId: "att-1" })).toBe("/clients/client-1/receipts/att-1");
  });

  it("a non-owner, or a visit with no client, gets no receipt link", () => {
    expect(staffReceiptHrefFor({ isOwner: false, clientId: "client-1" })).toBeUndefined();
    expect(staffReceiptHrefFor({ isOwner: true, clientId: "" })).toBeUndefined();
  });

  it("the modal uses it when no caller supplies one", () => {
    expect(MODAL).toContain("receiptHrefFor={receiptHrefFor ?? staffReceiptHrefFor(ctx)}");
  });
});
