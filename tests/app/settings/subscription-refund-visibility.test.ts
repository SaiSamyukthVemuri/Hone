import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { InvoiceHistory } from "@/app/(app)/settings/subscription/invoice-history";
import type { InvoiceRow } from "@/lib/subscriptions/billing-overview";

vi.mock("@/app/(app)/settings/subscription/actions", () => ({ loadOlderInvoices: vi.fn() }));

function history(row: Partial<InvoiceRow>) {
  const invoice: InvoiceRow = {
    id: "in_example", date: 1767225600, total: 4900, tax: 0, credited: 0, currency: "usd",
    status: "paid", pdf: "https://example.test/receipt", hosted: null, payable: false, former: false,
    ...row,
  };
  return renderToStaticMarkup(createElement(InvoiceHistory, {
    studioId: "studio-example", timezone: "America/Toronto", initial: { rows: [invoice], next: null },
  }));
}

it("shows a settled Solo refund, keeps the receipt and never asks for payment again", () => {
  const html = history({ refunded: 4900, former: true });
  expect(html).toContain(">Refunded<");
  expect(html.match(/\$49\.00 USD refunded/g)).toHaveLength(2);
  expect(html).toContain("Download invoice PDF");
  expect(html).not.toContain("Pay invoice");
});

it("keeps a partial refund distinct from credit in the invoiced currency", () => {
  const html = history({ currency: "cad", total: 5600, tax: 700, refunded: 1234, credited: 200 });
  expect(html).toContain(">Paid<");
  expect(html).not.toContain(">Refunded<");
  expect(html).toContain("$49.00 CAD plus $7.00 CAD tax");
  expect(html).toContain("$12.34 CAD refunded");
  expect(html).toContain("$2.00 CAD credit");
  expect(html).not.toContain("USD");
});

it("does not turn a missing refund lookup into a successful refund or a known zero", () => {
  const unknown = history({ refunded: null });
  expect(unknown).toContain("Refund status unavailable");
  expect(unknown).not.toContain(">Refunded<");
  const zero = history({ refunded: 0 });
  expect(zero).not.toContain("Refund status unavailable");
  expect(zero).not.toContain("USD refunded");
  expect(zero).toContain(">Paid<");
});
