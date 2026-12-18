export const DESK_PAYMENT_METHODS = ["paid_cash", "paid_e_transfer", "paid_other_external"] as const;
export type DeskPaymentMethod = (typeof DESK_PAYMENT_METHODS)[number];

export const DESK_METHOD_LABEL: Record<DeskPaymentMethod, string> = {
  paid_cash: "Cash",
  paid_e_transfer: "E-transfer",
  paid_other_external: "Other",
};

export type DeskCheckout = {
  appointmentStatus: string;
  amountCents: number | null;
  currency: "cad" | "usd" | null;
  methods: DeskPaymentMethod[];
  payment: DeskPaymentState;
  settledMethod: string | null;
  remainingCents: number | null;
};

export const DESK_PAYMENT_STATES = ["none", "paid", "partial", "still_owes", "waived", "card", "billed"] as const;
export type DeskPaymentState = (typeof DESK_PAYMENT_STATES)[number];

export const DESK_OWNER_SETTLED_TEXT: Partial<Record<DeskPaymentState, string>> = {
  still_owes: "The studio owner recorded that the client still owes for this visit. Ask the studio owner before taking a payment.",
  waived: "The studio owner waived the fee for this visit. Ask the studio owner before taking a payment.",
};

export function isDeskPaymentMethod(v: unknown): v is DeskPaymentMethod {
  return typeof v === "string" && (DESK_PAYMENT_METHODS as readonly string[]).includes(v);
}

// Constraint: Interac e-Transfer is Canadian; the database refuses it for a US studio.
export function deskMethodsFor(country: unknown): DeskPaymentMethod[] {
  return country === "US" ? ["paid_cash", "paid_other_external"] : [...DESK_PAYMENT_METHODS];
}

export function parseDeskCheckout(row: unknown): DeskCheckout | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const payment = r.payment;
  if (typeof r.appointment_status !== "string" || !(DESK_PAYMENT_STATES as readonly unknown[]).includes(payment)) return null;
  const amount = r.quoted_amount_cents;
  const amountCents = Number.isInteger(amount) && (amount as number) >= 0 ? (amount as number) : null;
  const currency = r.currency === "cad" || r.currency === "usd" ? r.currency : null;
  const remaining = r.remaining_cents;
  const remainingCents = Number.isInteger(remaining) && (remaining as number) > 0 ? (remaining as number) : null;
  if (payment === "partial" && remainingCents === null) return null;
  return {
    appointmentStatus: r.appointment_status,
    amountCents,
    currency,
    methods: deskMethodsFor(r.payment_country),
    payment: payment as DeskPaymentState,
    settledMethod: typeof r.settled_method === "string" ? r.settled_method : null,
    remainingCents: payment === "partial" ? remainingCents : null,
  };
}

export const DESK_RECORD_MESSAGE: Record<string, string> = {
  recorded: "Payment recorded. The visit is checked out.",
  already_settled: "This visit already has a payment recorded. Nothing was changed.",
  owner_recorded_still_owes: "The studio owner recorded that the client still owes for this visit. Nothing was recorded. Ask the studio owner to record the payment.",
  owner_recorded_waived: "The studio owner waived the fee for this visit. Nothing was recorded. Ask the studio owner before taking a payment.",
  owner_only: "Only the studio owner can do that.",
  fee_changed: "The price for this visit changed. Reload to see the current amount before recording a payment.",
  not_completed: "This visit is not completed yet, so it cannot be checked out.",
  not_found: "This appointment was not found in your studio.",
  visit_billed: "This visit uses split payments. The studio owner takes its payments.",
  card_payment_exists: "A card payment is already in progress or taken for this visit. The studio owner handles it.",
  card_attempt_open: "A card charge has been prepared for this visit. The studio owner must run or cancel it first.",
  tax_owner_only: "This studio charges tax on visits. The studio owner records this payment.",
  no_price: "This visit has no price set. The studio owner must set the price first.",
  nothing_due: "Nothing is due for this visit.",
  invalid_input: "Choose how the client paid and try again.",
  method_unavailable: "E-transfer is not available for this studio. Choose Cash or Other.",
  jurisdiction_missing: "This studio's payment country is not set up yet, so nothing was recorded. Ask the studio owner to contact Hone support.",
  not_authorized: "Your front desk access changed. Reload the desk.",
  unavailable: "We couldn't confirm whether the payment was recorded. Reload the visit before trying again.",
};

export function deskRecordOutcome(code: string): { ok: boolean; message: string } {
  return { ok: code === "recorded" || code === "already_settled", message: DESK_RECORD_MESSAGE[code] ?? DESK_RECORD_MESSAGE.unavailable };
}

export function classifyDeskRecordError(error: { code?: string; message?: string } | null): string {
  const message = typeof error?.message === "string" ? error.message : "";
  if (error?.code === "42501") return "not_authorized";
  if (error?.code === "PY004" || message.startsWith("visit_is_billed:")) return "visit_billed";
  if (message.startsWith("settlement_method_unavailable:")) return "method_unavailable";
  if (message.startsWith("payment_jurisdiction_missing:")) return "jurisdiction_missing";
  return "unavailable";
}
