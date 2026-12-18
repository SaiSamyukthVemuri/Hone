export const MARKETING_CONSENT_FIELD = "marketing_analytics_consent";
export const MARKETING_CONSENT_TEXT_VERSION = "marketing_analytics_v1";

export function parseMarketingConsent(
  value: FormDataEntryValue | null | undefined,
): boolean {
  return value === "true" || value === "on";
}

export type BookingMarketingConsentRow = {
  studio_id: string;
  appointment_id: string;
  client_id: string | null;
  marketing_analytics_consent: boolean;
  consent_text_version: string;
  consent_source: "public_booking";
};

export function buildBookingMarketingConsentRow(input: {
  studioId: string;
  appointmentId: string;
  clientId?: string | null;
  consent: boolean;
}): BookingMarketingConsentRow {
  return {
    studio_id: input.studioId,
    appointment_id: input.appointmentId,
    client_id: input.clientId ?? null,
    marketing_analytics_consent: input.consent,
    consent_text_version: MARKETING_CONSENT_TEXT_VERSION,
    consent_source: "public_booking",
  };
}
