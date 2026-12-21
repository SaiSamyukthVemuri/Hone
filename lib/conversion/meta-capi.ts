import "server-only";
import { createHash } from "node:crypto";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function normalizeEmailForMeta(
  email: string | null | undefined,
): string | null {
  const e = (email ?? "").trim().toLowerCase();
  return e.length > 2 && e.includes("@") ? e : null;
}

export function normalizePhoneForMeta(
  phone: string | null | undefined,
  defaultCountryCode = "1",
): string | null {
  const digits = (phone ?? "").replace(/[^\d]/g, "");
  if (!digits) return null;
  const withCc = digits.length === 10 ? `${defaultCountryCode}${digits}` : digits;
  return withCc.length >= 11 && withCc.length <= 15 ? withCc : null;
}

const SAFE_MODALITIES = ["electrolysis", "laser", "consultation"] as const;
export function safeServiceCategory(
  modality: string | null | undefined,
): string {
  const m = (modality ?? "").trim().toLowerCase();
  return (SAFE_MODALITIES as readonly string[]).includes(m) ? m : "other";
}

export type MetaTrackingConfig = {
  pixelId: string | null;
  enabled: boolean;
  testEventCode?: string | null;
};

export type BookingConversionInput = {
  appointmentId: string;
  eventTimeUnixSeconds: number;
  email?: string | null;
  phone?: string | null;
  clientIp?: string | null;
  userAgent?: string | null;
  serviceModality?: string | null;
  eventSourceUrl?: string | null;
};

export type MetaUserData = {
  em?: string[];
  ph?: string[];
  client_ip_address?: string;
  client_user_agent?: string;
};

export type MetaScheduleEvent = {
  event_name: "Schedule";
  event_time: number;
  event_id: string;
  action_source: "website";
  event_source_url?: string;
  user_data: MetaUserData;
  custom_data?: { service_category: string };
};

export type BuildResult =
  | { ok: true; eventId: string; event: MetaScheduleEvent }
  | { ok: false; skippedReason: string };

export function bookingEventId(appointmentId: string): string {
  return `hone_booking_${appointmentId}`;
}

export function buildScheduleEvent(
  config: MetaTrackingConfig,
  booking: BookingConversionInput,
): BuildResult {
  if (!config.enabled) return { ok: false, skippedReason: "tracking_disabled" };
  if (!config.pixelId) return { ok: false, skippedReason: "missing_pixel_id" };
  if (!booking.appointmentId) {
    return { ok: false, skippedReason: "missing_appointment_id" };
  }

  const eventId = bookingEventId(booking.appointmentId);

  const user_data: MetaUserData = {};
  const em = normalizeEmailForMeta(booking.email);
  if (em) user_data.em = [sha256Hex(em)];
  const ph = normalizePhoneForMeta(booking.phone);
  if (ph) user_data.ph = [sha256Hex(ph)];
  if (booking.clientIp) user_data.client_ip_address = booking.clientIp;
  if (booking.userAgent) user_data.client_user_agent = booking.userAgent;

  const event: MetaScheduleEvent = {
    event_name: "Schedule",
    event_time: booking.eventTimeUnixSeconds,
    event_id: eventId,
    action_source: "website",
    user_data,
  };
  if (booking.eventSourceUrl) event.event_source_url = booking.eventSourceUrl;
  if (booking.serviceModality != null) {
    event.custom_data = {
      service_category: safeServiceCategory(booking.serviceModality),
    };
  }
  return { ok: true, eventId, event };
}

export function buildCapiRequestBody(
  events: MetaScheduleEvent[],
  testEventCode?: string | null,
): { data: MetaScheduleEvent[]; test_event_code?: string } {
  const body: { data: MetaScheduleEvent[]; test_event_code?: string } = {
    data: events,
  };
  if (testEventCode) body.test_event_code = testEventCode;
  return body;
}
