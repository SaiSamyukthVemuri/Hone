import type Stripe from "stripe";

export type InvoiceTaxLine = { amount: number; behavior: string; reason: string | null; tax: string | null };

export const TAX_RATES = "total_taxes.tax_rate_details.tax_rate";

// Constraint: every rate has its own id at Stripe, so a tax is its place and type; expand TAX_RATES.
function taxOfRate(rate: unknown): string | null {
  if (!rate || typeof rate !== "object") return null;
  const { country, state, tax_type } = rate as Stripe.TaxRate;
  return `${country ?? "ZZ"}${state ? "-" + state : ""}/${tax_type ?? "tax"}`;
}

export const taxLines = (invoice: Pick<Stripe.Invoice, "total_taxes">): InvoiceTaxLine[] =>
  (invoice.total_taxes ?? []).map((line) => ({
    amount: line.amount, behavior: line.tax_behavior, reason: line.taxability_reason ?? null, tax: taxOfRate(line.tax_rate_details?.tax_rate),
  }));

export type TaxAmount = Pick<InvoiceTaxLine, "amount" | "tax">;

export function chargedTaxes(lines: readonly TaxAmount[]): string[] {
  const charged = lines.filter((line) => line.amount > 0).map((line) => line.tax);
  if (charged.includes(null)) throw new Error("tax_name_unavailable");
  return [...new Set(charged as string[])];
}

export function taxName(tax: string): string {
  const type = tax.slice(tax.indexOf("/") + 1);
  return /^(gst|hst|pst|qst|rst)$/.test(type) ? type.toUpperCase() : type.replaceAll("_", " ");
}

export const announcedIn = (invoiceId: string): string[] => invoiceId.split(":")[2]?.split(",") ?? [];
