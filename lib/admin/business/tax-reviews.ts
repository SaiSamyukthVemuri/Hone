import { taxOffInvoices, type Book } from "./definitions";
import type { Sample } from "./sample";

export const INVOICE_OUTCOMES = { no_correction: "No correction needed", needs_correction: "Needs a correction", corrected: "Corrected" } as const;
export type InvoiceOutcome = keyof typeof INVOICE_OUTCOMES;
export type InvoiceReview = { outcome: InvoiceOutcome; note: string | null; at: string };
export type TaxInvoice = { invoice: string; studioId: string | null; studio: string; currency: string; totalCents: number; paidAt: string; review: InvoiceReview | null };
export type RegistrationReview = { place: string; entity: string; type: string; number: string; effectiveOn: string; confirmedWith: string; at: string };
export type TaxReviews = { invoices: TaxInvoice[] | null; registrations: RegistrationReview[] | null };

// Constraint: an invoice that needs a correction stays open until someone writes down that it was corrected.
export const isOpen = ({ review }: TaxInvoice) => !review || review.outcome === "needs_correction";
export const openInvoices = (list: readonly TaxInvoice[]) => list.filter(isOpen);
export const hiddenNumber = (number: string) => (number.length > 4 ? "•••• " + number.slice(-4) : "••••");

export function sampleReviews(book: Book, { invoiceReviews, registrations }: Pick<Sample, "invoiceReviews" | "registrations">): TaxReviews {
  const names = new Map(book.studios.map((s) => [s.id, s.name]));
  const reviews = new Map(invoiceReviews.map(({ invoice, ...review }) => [invoice, review]));
  return {
    registrations,
    invoices: taxOffInvoices(book).map((e) => ({ invoice: e.record, studioId: e.studioId, studio: names.get(e.studioId ?? "") ?? "Removed studio", currency: e.currency, totalCents: e.totalCents, paidAt: e.at, review: reviews.get(e.record) ?? null })),
  };
}
