import type { Studio, StudioAvailabilityDefault } from "@/lib/types/database";
import { computeBookingReadiness, isPubliclyBookable } from "@/lib/booking/readiness";
import { isOpenDay, type NewClientReadiness } from "@/lib/booking/new-client-readiness";
import { onboardingBookingReadiness } from "./booking-readiness";
import type { OnboardingSignals } from "./steps";

export type BookingSignalStudio = Pick<
  Studio,
  | "name"
  | "slug"
  | "address"
  | "timezone"
  | "default_appointment_duration_minutes"
  | "buffer_minutes"
  | "public_booking_horizon_months"
>;

export type BookingSignals = Pick<
  OnboardingSignals,
  "hasSlug" | "hasService" | "hasAvailability" | "isPubliclyBookable" | "bookingReadiness" | "publicBookingUrl"
>;

export function deriveBookingSignals(input: {
  studio: BookingSignalStudio;
  activeServicesCount: number;
  availabilityDefaults: Pick<StudioAvailabilityDefault, "is_open" | "open_time" | "close_time">[];
  readiness: NewClientReadiness | null;
  appOrigin: string;
}): BookingSignals {
  const { studio, activeServicesCount, availabilityDefaults, readiness, appOrigin } = input;
  const openAvailabilityDaysCount = availabilityDefaults.filter((d) => isOpenDay(d)).length;

  const hasSlug = typeof studio.slug === "string" && studio.slug.trim().length > 0;
  return {
    hasSlug,
    hasService: activeServicesCount >= 1,
    hasAvailability: openAvailabilityDaysCount >= 1,
    isPubliclyBookable: hasSlug && isPubliclyBookable({ activeServicesCount, openAvailabilityDaysCount }),
    bookingReadiness: readiness ? onboardingBookingReadiness(readiness) : { state: "unknown" },
    publicBookingUrl: computeBookingReadiness({ studio, activeServicesCount, openAvailabilityDaysCount, appOrigin })
      .publicBookingUrl,
  };
}
