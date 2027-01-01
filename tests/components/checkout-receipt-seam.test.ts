// @vitest-environment jsdom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PaymentSummaryCard } from "@/components/payment/payment-summary-card";

const paid = { kind: "paid" as const, headline: "Paid", tone: "paid" as const, amountCents: 4520, currency: "cad" as const };

describe("checkout success state: receipt seam for the unified receipts lane", () => {
  it("links to the receipt only when a receipt href is given", () => {
    expect(renderToStaticMarkup(h(PaymentSummaryCard, { summary: paid }))).not.toContain("View receipt");
    const html = renderToStaticMarkup(h(PaymentSummaryCard, { summary: paid, receiptHref: "/receipts/R-1001" }));
    expect(html).toContain('href="/receipts/R-1001"');
    expect(html).toContain("View receipt");
  });

  it("QuickCheckoutModal hands receiptHrefFor to the card success and succeeded states", () => {
    const modal = readFileSync("components/quick-checkout-modal.tsx", "utf8");
    const card = readFileSync("components/session-payment-prepare-card.tsx", "utf8");
    expect(modal).toContain("receiptHrefFor={receiptHrefFor ?? staffReceiptHrefFor(ctx)}");
    expect(card.match(/receiptHref=\{receiptHrefFor\?\.\(\{ kind: "card_charge", attemptId: attempt\.id \}\) \?\? null\}/g)).toHaveLength(2);
  });
});
