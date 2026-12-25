import { rowsToCsv } from "@/lib/csv";
import { amountOf, entriesIn, isReturn, signedTax, taxOf, type Book } from "./definitions";
import { dayOf, type Filters } from "./period";
import { countryName, countryOf, placeName } from "./places";
import { kindName } from "./transactions";

const DATA = { live: "Live", test: "Stripe test mode", sample: "Sample" } as const;
const units = (cents: number | null) => (cents === null ? null : cents / 100);

const SUMMARY = ["From", "To", "Country", "Jurisdiction", "Tax", "Currency", "Tax collected", "Tax refunded", "Net tax", "Remitted", "Complete", "Data"];
export function taxSummaryCsv(book: Book, { period, currency }: Filters, place: string | null): string {
  const base = { From: period.from, To: period.to, Currency: currency, Remitted: "No filing data", Data: DATA[book.mode] };
  const lines = new Map<string, { place: string; tax: string; collected: number; refunded: number }>();
  for (const e of entriesIn(book, period, currency)) {
    if (e.source !== "subscription" || e.taxCents === null) continue;
    const sign = Math.sign(signedTax(e) ?? 0);
    for (const part of e.taxes) {
      if (place && part.place !== place && !part.place.startsWith(place + "-")) continue;
      const key = part.place + "/" + part.tax;
      const row = lines.get(key) ?? { place: part.place, tax: part.tax, collected: 0, refunded: 0 };
      lines.set(key, isReturn(e) ? { ...row, refunded: row.refunded - sign * part.cents } : { ...row, collected: row.collected + part.cents });
    }
  }
  const tax = taxOf(book, period, currency, place);
  const amount = (f: typeof tax.net) => { const cents = amountOf(f); return cents === null ? null : units(cents); };
  return rowsToCsv(SUMMARY, [
    ...[...lines.values()].sort((a, b) => a.place.localeCompare(b.place) || a.tax.localeCompare(b.tax)).map((r) => ({
      ...base, Country: countryName(countryOf(r.place)), Jurisdiction: placeName(r.place), Tax: r.tax, "Tax collected": units(r.collected), "Tax refunded": units(r.refunded), "Net tax": units(r.collected - r.refunded), Complete: "Yes",
    })),
    ...(tax.unplaced !== 0 ? [{ ...base, Country: "", Jurisdiction: "Not split by place", Tax: "", "Net tax": units(tax.unplaced), Complete: "No" }] : []),
    { ...base, Country: "", Jurisdiction: place ? placeName(place) + ", total" : "Total", Tax: "", "Tax collected": amount(tax.collected), "Tax refunded": amount(tax.refunded), "Net tax": amount(tax.net), Complete: tax.net.state === "value" ? "Yes" : "No" },
  ]);
}

const RECORDS = ["Date (Toronto)", "Studio", "Type", "Invoice", "Country", "Jurisdiction", "Tax", "Currency", "Invoice amount with tax", "Tax amount", "Tax off when paid", "Data"];
export function taxRecordsCsv(book: Book, { period, currency }: Filters, place: string | null): string {
  const names = new Map(book.studios.map((s) => [s.id, s.name]));
  return rowsToCsv(RECORDS, entriesIn(book, period, currency).filter((e) => e.source === "subscription").sort((a, b) => a.at.localeCompare(b.at)).flatMap((e) => {
    const sign = Math.sign(signedTax(e) ?? 0);
    const base = { "Date (Toronto)": dayOf(e.at), Studio: names.get(e.studioId ?? "") ?? "Removed studio", Type: kindName(e), Invoice: e.record, Currency: e.currency, "Invoice amount with tax": units(e.totalCents), "Tax off when paid": e.taxOff ? "Yes" : "No", Data: DATA[book.mode] };
    const parts = e.taxes.filter((p) => !place || p.place === place || p.place.startsWith(place + "-"));
    if (parts.length > 0) return parts.map((p) => ({ ...base, Country: countryName(countryOf(p.place)), Jurisdiction: placeName(p.place), Tax: p.tax, "Tax amount": units(sign * p.cents) }));
    return place ? [] : [{ ...base, Country: "", Jurisdiction: "", Tax: "", "Tax amount": e.taxCents === null ? "Not known" : units(signedTax(e)) }];
  }));
}
