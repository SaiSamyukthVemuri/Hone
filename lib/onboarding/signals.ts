import "server-only";
import { createClient } from "@/lib/supabase/server";
import {
  getActiveServices,
  getAvailabilityDefaults,
} from "@/lib/booking/queries";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { deriveConnectCapability } from "@/lib/payments/payment-status-presenter";
import type { Studio } from "@/lib/types/database";
import { getNewClientReadiness } from "@/lib/booking/new-client-readiness";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { studioTimezoneChoices } from "@/lib/studios/studio-timezone";
import { isNewStudio, withoutHeldTimezones } from "@/lib/studios/zone-hold";
import { deriveBookingSignals } from "./booking-signals";
import type { OnboardingSignals } from "./steps";

type SignalStudio = Pick<
  Studio,
  | "id"
  | "name"
  | "slug"
  | "address"
  | "timezone"
  | "created_at"
  | "default_appointment_duration_minutes"
  | "buffer_minutes"
  | "public_booking_horizon_months"
>;

export async function getOnboardingSignals(
  studio: SignalStudio,
): Promise<OnboardingSignals> {
  const supabase = await createClient();

  const [services, availabilityDefaults, payment, readiness, jurisdiction] = await Promise.all([
    getActiveServices(studio.id, "readiness"),
    getAvailabilityDefaults(studio.id),
    supabase.rpc("get_studio_payment_settings_display", {
      p_studio_id: studio.id,
      p_stripe_livemode: inferStripeLivemode(),
    }),
    getNewClientReadiness(studio).catch(() => null),
    getStudioPaymentJurisdiction(studio.id),
  ]);

  const booking = deriveBookingSignals({
    studio,
    activeServicesCount: services.length,
    availabilityDefaults,
    readiness,
    appOrigin: getRequiredAppOrigin(),
  });

  const zones = studioTimezoneChoices(jurisdiction.ok ? jurisdiction.jurisdiction.country : null);
  const rows = payment.data as
    | Array<{
        account_status: string | null;
        charges_enabled: boolean | null;
        payouts_enabled: boolean | null;
      }>
    | null;
  const row = Array.isArray(rows) ? rows[0] : (rows ?? null);
  const capability = deriveConnectCapability(
    row
      ? {
          accountStatus: row.account_status ?? null,
          chargesEnabled: row.charges_enabled === true,
          payoutsEnabled: row.payouts_enabled === true,
        }
      : payment.error
        ? undefined
        : null,
  );

  return {
    studioName: studio.name,
    ...booking,
    paymentsReady: capability === "ready",
    studioTimezone: studio.timezone,
    timezoneChoices: isNewStudio(studio) ? withoutHeldTimezones(zones, studio.timezone) : zones,
  };
}
