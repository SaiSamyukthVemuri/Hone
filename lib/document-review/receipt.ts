import { KNOWN_CURRENCIES, parseMoneyText } from "@/lib/practice-finance/money-text";
import { formatMinor } from "@/lib/vendor/freshbos/money";
import { normalizeReceipt } from "@/lib/vendor/freshbos/receipt-normalize";

import type { Review } from "./types";

type Line = { source: string; value: string };

function match(lines: string[], pattern: RegExp): Line[] {
  return lines.flatMap(source => {
    const value = pattern.exec(source)?.[1];
    return value ? [{ source, value }] : [];
  });
}

function amount(line: Line | undefined) {
  if (!line || !/\d\.\d\d(?:\s*[a-z]{3})?$/i.test(line.value)) return null;
  // Constraint: Ignore the parser's fallback currency. Only printed currencies are evidence.
  const parsed = parseMoneyText(line.value, "CAD");
  if (!parsed.ok || parsed.cents < 0) return null;
  return {
    value: formatMinor(parsed.cents),
    cents: parsed.cents,
    currency: parsed.explicit ? parsed.currency : null,
    source: line.source,
  };
}

export function readReceipt(text: string): Review {
  if (text.length > 20000) return { fields: [], warnings: ["Use one receipt at a time."] };
  const lines = text.split(/[\r\n]+/).map(s => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  const vendors = match(lines, /^(?:vendor|merchant|sold by|paid to)(?:: ?| )(.{1,200})$/i);
  const dates = match(lines, /^(?:(?:purchase date|transaction date|date)(?:: ?| ))?(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})$/i);
  const totals = match(lines, /^(?:grand total|amount paid|total(?! tax\b)(?: paid)?)(?:: ?| )(.+)$/i);
  const taxes = match(lines, /^(?:total tax|sales tax|tax|gst|hst|pst|qst|vat)(?: \d{1,2}(?:\.\d+)?%)?(?:: ?| )(.+)$/i);
  const subtotals = match(lines, /^sub ?total(?:: ?| )(.+)$/i);
  const codes = match(lines, /^(?:currency(?:: ?| ))?([a-z]{3})$/i)
    .filter(line => /^currency/i.test(line.source) || KNOWN_CURRENCIES.some(code => code === line.value.toUpperCase()));
  const warnings: string[] = [];
  const fields: Review["fields"] = [];

  const first = lines[0] ?? "";
  const heading = first !== codes[0]?.source && /^[\p{L}][\p{L} &'’.-]{2,79}$/u.test(first)
    && !/^(?:receipt|invoice|sale|purchase|tax|customer|order|cash|payment|date|total|refund|return|thank you|welcome|currency|subtotal|hst|gst|vat|credit note|void)\b/i.test(first);
  const vendor = vendors.length === 1 ? vendors[0] : !vendors.length && heading ? { value: first, source: first } : undefined;
  const date = dates.length === 1 ? dates[0] : undefined;
  const total = totals.length === 1 ? amount(totals[0]) : null;
  const tax = taxes.length === 1 ? amount(taxes[0]) : null;
  const subtotal = subtotals.length === 1 ? amount(subtotals[0]) : null;
  const code = codes.length === 1 ? codes[0] : undefined;
  const currency = total?.currency ?? code?.value.toUpperCase();
  const source = total?.currency ? total.source : code?.source;
  const normalized = normalizeReceipt({ vendor: vendor?.value, date: date?.value, total: total?.value, tax: tax?.value, currency });

  if (normalized.vendor && vendor) fields.push({ key: "vendor", label: "Paid to", value: normalized.vendor, source: vendor.source });
  if (normalized.date && date) fields.push({ key: "date", label: "Receipt date", value: normalized.date, source: date.source });
  if (!normalized.date) warnings.push("Check the purchase date on the receipt.");
  if (!normalized.vendor) warnings.push("Check who issued the receipt.");
  if (!total || !normalized.total || lines.some(line => /^(refund|return|credit note|void)\b/i.test(line))) {
    warnings.push("Enter the final amount manually. Use one paid receipt with a clear total.");
  } else if (taxes.length > 1 || (taxes.length && !normalized.tax) || subtotals.length > 1 ||
    (subtotals.length && (!subtotal || subtotal.cents + (tax?.cents ?? 0) !== total.cents))) {
    warnings.push("Check the subtotal, tax and final amount. Enter them manually.");
  } else if (codes.length > 1 || (currency && !KNOWN_CURRENCIES.some(code => currency === code)) ||
    [code?.value.toUpperCase(), tax?.currency, subtotal?.currency].some(c => c && currency && c !== currency)) {
    warnings.push("The currencies differ. Enter the amounts in the studio currency.");
  } else {
    if (normalized.currency && source) fields.push({ key: "currency", label: "Currency", value: normalized.currency, source });
    else warnings.push("No currency confirmed. Enter the amounts in the studio currency.");
    fields.push({ key: "total", label: "Total paid", value: normalized.total, source: total.source });
    if (normalized.tax && tax) fields.push({ key: "tax", label: "Tax", value: normalized.tax, source: tax.source });
  }
  return { fields, warnings };
}
