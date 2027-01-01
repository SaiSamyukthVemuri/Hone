export type SavedCard = { id: string; brand: string; last4: string; expMonth: number; expYear: number };

export type CardChangeBlock =
  | "forms_unavailable"
  | "not_offered"
  | "sign_authorization"
  | "authorization_updated"
  | "studio_not_ready"
  | "charge_in_progress"
  | "charge_check_failed";

export type PaymentMethodsState =
  | { kind: "read_failed" }
  | { kind: "ready"; card: SavedCard | null; blocked: CardChangeBlock | null };

export type CardAuthorization = "unknown" | "none" | "unsigned" | "out_of_date" | "current";

export function paymentMethodsState(input: {
  card: SavedCard | null | undefined;
  authorization: CardAuthorization;
  publishableKeyReady: boolean;
  chargeInFlight: boolean | undefined;
}): PaymentMethodsState {
  if (input.card === undefined) return { kind: "read_failed" };
  const blocked: Record<CardAuthorization, CardChangeBlock | null> = {
    unknown: "forms_unavailable",
    none: "not_offered",
    unsigned: "sign_authorization",
    out_of_date: "authorization_updated",
    current: input.publishableKeyReady ? null : "studio_not_ready",
  };
  const chargeBlock = input.card === null ? null
    : input.chargeInFlight === undefined ? "charge_check_failed"
    : input.chargeInFlight ? "charge_in_progress" : null;
  return { kind: "ready", card: input.card, blocked: blocked[input.authorization] ?? chargeBlock };
}

const BRANDS: Record<string, string> = {
  amex: "American Express", diners: "Diners Club", discover: "Discover", jcb: "JCB",
  mastercard: "Mastercard", unionpay: "UnionPay", visa: "Visa",
};

export function cardBrandLabel(brand: string): string {
  return BRANDS[brand.toLowerCase()] ?? (brand ? brand[0].toUpperCase() + brand.slice(1) : "Card");
}

export function cardExpiry(card: Pick<SavedCard, "expMonth" | "expYear">): string {
  return `${String(card.expMonth).padStart(2, "0")}/${card.expYear}`;
}
