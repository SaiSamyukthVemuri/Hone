export const TRACKING_PROVIDERS = [
  "meta",
  "google_ads",
  "ga4",
  "tiktok",
  "pinterest",
  "linkedin",
  "microsoft_ads",
  "custom",
] as const;
export type TrackingProvider = (typeof TRACKING_PROVIDERS)[number];

export const CONVERSION_EVENT_NAMES = [
  "lead_submitted",
  "booking_started",
  "booking_confirmed",
  "appointment_completed",
  "client_converted",
  "referral_created",
] as const;
export type ConversionEventName = (typeof CONVERSION_EVENT_NAMES)[number];

export type ConversionEvent = {
  name: ConversionEventName;
  studioId: string;
  eventId: string;
  eventTimeUnixSeconds: number;
  eventSourceUrl?: string | null;
  email?: string | null;
  phone?: string | null;
  clientIp?: string | null;
  userAgent?: string | null;
  serviceCategory?: string | null;
};

export type ProviderConfig = {
  provider: TrackingProvider;
  enabled: boolean;
  browserTagId?: string | null;
  conversionActionId?: string | null;
  testEventCode?: string | null;
  consentMode?: string | null;
};

export type ProviderPayload = {
  provider: TrackingProvider;
  eventId: string;
  body: unknown;
};

export type SendResult =
  | { ok: true; providerEventId?: string | null }
  | { ok: false; retryable: boolean; errorSafe: string };

export type SendContext = { token: string; timeoutMs?: number };

export type ConversionProviderAdapter = {
  provider: TrackingProvider;
  buildPayload(
    event: ConversionEvent,
    config: ProviderConfig,
  ): ProviderPayload | null;
  send(
    payload: ProviderPayload,
    config: ProviderConfig,
    ctx?: SendContext,
  ): Promise<SendResult>;
};

export type DeliveryStatus = "skipped" | "sent" | "failed";

export type DeliveryRecord = {
  studioId: string;
  provider: TrackingProvider;
  internalEventName: ConversionEventName;
  eventId: string;
  status: DeliveryStatus;
  skippedReason?: string | null;
  providerEventId?: string | null;
  lastErrorSafe?: string | null;
};

export type MarketingConsent = {
  granted: boolean;
  policyVersion?: string | null;
};
