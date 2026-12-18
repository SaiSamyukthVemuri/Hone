export type ReadFailure = "too_many_appointments" | "read_failed" | "currency_unknown" | "not_reconciled" | "no_evidence_read";

export type FigureRead<T> = { ok: true; value: T } | { ok: false; reason: ReadFailure };
export type Figure<T> = { available: true; value: T } | { available: false; reason: ReadFailure };

export function figureFrom<T, U>(read: FigureRead<T>, pick: (v: T) => U): Figure<U> {
  return read.ok ? { available: true, value: pick(read.value) } : { available: false, reason: read.reason };
}

export const FIGURE_UNAVAILABLE_COPY: Record<ReadFailure, string> = {
  too_many_appointments: "Too many appointments to summarise this at once.",
  read_failed: "This figure could not be read right now.",
  currency_unknown: "The studio's payment currency is not set.",
  not_reconciled: "These figures do not match the Statements for the same visits, so no total is shown.",
  no_evidence_read: "No kind of price evidence could be read, so no service value is shown.",
};

export function unavailableText(reason: ReadFailure): string {
  return `Unavailable: ${FIGURE_UNAVAILABLE_COPY[reason]}`;
}
