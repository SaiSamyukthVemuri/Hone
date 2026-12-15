export type BookingCardPolicy = "disabled" | "optional" | "required";

export type FirstVisitCardFieldHandle = {
  confirm(holdId: string): Promise<{ ok: true } | { ok: false; message: string }>;
};

export type FirstVisitCardFieldProps = {
  policy: Exclude<BookingCardPolicy, "disabled">;
  stripeAccountId: string;
  publishableKey: string;
  disabled: boolean;
  onChange(state: { selected: boolean; complete: boolean }): void;
};

export function parseBookingCardPolicy(value: unknown): BookingCardPolicy {
  return value === "optional" || value === "required" ? value : "disabled";
}

export const BOOKING_INTAKE_POLICIES = ["before_confirmation", "after_booking", "not_requested"] as const;

export type BookingIntakePolicy = (typeof BOOKING_INTAKE_POLICIES)[number];

export function parseBookingIntakePolicy(value: unknown): BookingIntakePolicy {
  return value === "after_booking" || value === "not_requested" ? value : "before_confirmation";
}
