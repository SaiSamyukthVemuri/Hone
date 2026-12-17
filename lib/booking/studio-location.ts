export const ADDRESS_VISIBILITY_VALUES = ["booking_page", "emails", "both"] as const;
export type AddressVisibility = (typeof ADDRESS_VISIBILITY_VALUES)[number];

type LocationFields = {
  address: string | null;
  address_visibility?: unknown;
  arrival_instructions?: unknown;
};

export function isAddressVisibility(value: unknown): value is AddressVisibility {
  return (
    typeof value === "string" &&
    (ADDRESS_VISIBILITY_VALUES as readonly string[]).includes(value)
  );
}

export function addressVisibilityOf(studio: LocationFields): AddressVisibility {
  return isAddressVisibility(studio.address_visibility)
    ? studio.address_visibility
    : "both";
}

function nonBlankAddress(studio: LocationFields): string | null {
  return typeof studio.address === "string" && studio.address.trim() !== ""
    ? studio.address
    : null;
}

export function publicBookingAddress(studio: LocationFields): string | null {
  return addressVisibilityOf(studio) === "emails" ? null : nonBlankAddress(studio);
}

export function appointmentEmailAddress(studio: LocationFields): string | null {
  return addressVisibilityOf(studio) === "booking_page" ? null : nonBlankAddress(studio);
}

export function forPublicBookingPage<T extends LocationFields>(studio: T): T {
  const view: T = { ...studio, address: publicBookingAddress(studio) };
  if ("arrival_instructions" in view) view.arrival_instructions = null;
  return view;
}

export function forAppointmentEmail<T extends LocationFields>(studio: T): T {
  return { ...studio, address: appointmentEmailAddress(studio) };
}
