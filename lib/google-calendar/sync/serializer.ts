import "server-only";
import { buildEventMarker } from "./event-id";
import type { GoogleEventPayload } from "./google-rest-client";

export type SerializerInput = {
  startsAt: string;
  endsAt: string;
  studioTimezone: string;
  linkId: string;
};

export type SerializerResult =
  | { ok: true; payload: GoogleEventPayload }
  | { ok: false; reason: string };

const SUMMARY_CONSTANT = "Hone appointment";

function toUtcRfc3339(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function buildAppointmentEventPayload(input: SerializerInput): SerializerResult {
  const tz = typeof input.studioTimezone === "string" ? input.studioTimezone.trim() : "";
  if (!tz) return { ok: false, reason: "missing_studio_timezone" };

  const startMs = Date.parse(input.startsAt);
  const endMs = Date.parse(input.endsAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, reason: "invalid_datetime" };
  }
  if (endMs <= startMs) {
    return { ok: false, reason: "end_not_after_start" };
  }
  const start = toUtcRfc3339(input.startsAt);
  const end = toUtcRfc3339(input.endsAt);
  if (!start || !end) return { ok: false, reason: "invalid_datetime" };

  const payload: GoogleEventPayload = {
    summary: SUMMARY_CONSTANT,
    start: { dateTime: start, timeZone: tz },
    end: { dateTime: end, timeZone: tz },
    visibility: "private",
    transparency: "opaque",
    extendedProperties: { private: buildEventMarker(input.linkId) },
    // Deliberately omitted: reminders (inherit calendar defaults), attendees,
    // recurrence, description, location, and every excluded/PHI field.
  };
  return { ok: true, payload };
}
