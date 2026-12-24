export type InvoiceTaxLine = { amount: number; behavior: string; reason: string | null };

export type BillingInvoice = {
  id: string;
  live: boolean;
  subscription: string | null;
  customer: string | null;
  reason: string | null;
  status: string | null;
  finalizationError: string | null;
  created: number;
  periodStart: number | null;
  currency: string;
  price: string | null;
  subtotal: number;
  discount: number;
  taxes: InvoiceTaxLine[];
  total: number;
  automaticTax: { enabled: boolean; status: string | null };
  place: { country: string | null; state: string | null };
  creditUsed: number;
  creditNotes: number;
  amountPaid: number;
  collected: number;
};

export type InvoiceTerms = { price: string; currency: string; amount: number; discount: number };

export type InvoiceExpectation = {
  live: boolean;
  subscription: string;
  customer: string;
  terms: InvoiceTerms | null;
};

export type InvoiceRefusal =
  | "wrong_mode"
  | "subscription_not_recognized"
  | "unrecognized_price"
  | "unrecognized_currency"
  | "unrecognized_amount"
  | "unrecognized_discount"
  | "unrecognized_tax"
  | "unrecognized_total";

export type InvoiceTaxConcern =
  | { kind: "tax_off"; status: string }
  | { kind: "tax_not_collected"; reason: string; country: string | null; state: string | null };

export type InvoiceVerdict =
  | { ok: false; reason: InvoiceRefusal }
  | { ok: true; settled: boolean; concern: InvoiceTaxConcern | null };

const NORMAL_ZERO_TAX: ReadonlySet<string> = new Set([
  "customer_exempt",
  "not_subject_to_tax",
  "portion_product_exempt",
  "product_exempt",
  "product_exempt_holiday",
  "reverse_charge",
  "zero_rated",
]);

function refusal(invoice: BillingInvoice, expected: InvoiceExpectation): InvoiceRefusal | null {
  const { terms } = expected;
  if (invoice.live !== expected.live) return "wrong_mode";
  if (invoice.subscription !== expected.subscription || invoice.customer !== expected.customer) return "subscription_not_recognized";
  if (!terms || invoice.price !== terms.price) return "unrecognized_price";
  if (invoice.currency !== terms.currency) return "unrecognized_currency";
  if (invoice.subtotal !== terms.amount) return "unrecognized_amount";
  if (invoice.discount !== terms.discount) return "unrecognized_discount";
  if (!invoice.automaticTax.enabled && invoice.taxes.length > 0) return "unrecognized_tax";
  if (invoice.taxes.some((line) => line.behavior !== "exclusive" || !(line.amount >= 0))) return "unrecognized_tax";
  const tax = invoice.taxes.reduce((sum, line) => sum + line.amount, 0);
  return invoice.total === invoice.subtotal - invoice.discount + tax ? null : "unrecognized_total";
}

// Constraint: a payment taken without tax still opens the studio, the operator settles the tax later.
function taxConcern(invoice: BillingInvoice): InvoiceTaxConcern | null {
  const { enabled, status } = invoice.automaticTax;
  if (!enabled || status !== "complete") return { kind: "tax_off", status: enabled ? status ?? "unknown" : "off" };
  const lines = invoice.taxes.length > 0 ? invoice.taxes : [{ amount: 0, reason: null }];
  const odd = lines.find((line) => line.amount === 0 && !NORMAL_ZERO_TAX.has(line.reason ?? ""));
  return odd ? { kind: "tax_not_collected", reason: odd.reason ?? "unknown", ...invoice.place } : null;
}

export function checkInvoice(invoice: BillingInvoice, expected: InvoiceExpectation): InvoiceVerdict {
  const reason = refusal(invoice, expected);
  if (reason) return { ok: false, reason };
  const settled =
    invoice.status === "paid" &&
    invoice.collected === invoice.amountPaid &&
    invoice.amountPaid + invoice.creditUsed + invoice.creditNotes === invoice.total;
  return { ok: true, settled, concern: taxConcern(invoice) };
}
