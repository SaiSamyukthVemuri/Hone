import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import "server-only";
import { cache } from "react";
import type { Service, Studio, StudioAvailabilityDefault } from "@/lib/types/database";
import { isBookableByNewClient } from "@/lib/booking/consultation";
import { createClient } from "@/lib/supabase/server";
import { getStudioWideDefaultsSafe } from "@/lib/booking/studio-wide-availability";
import { isValidTimeZone } from "@/lib/studios/new-studio";
import {
  getNewClientAdmissionMode,
  type NewClientAdmission,
} from "@/lib/booking/new-client-admission";
import {
  CONSENT_SETTINGS_HREF,
  getTreatmentConsentReadiness,
  type TreatmentConsentReadiness,
} from "@/lib/consent/launch-readiness";
import { getActiveServices } from "@/lib/booking/queries";

export type ReadinessAuthority =
  | "services"
  | "availability"
  | "treatment_consent"
  | "admission";

export type NewClientBlockerKey =
  | "studio_name"
  | "booking_link"
  | "booking_settings"
  | "consultation_service"
  | "availability"
  | "treatment_consent"
  | "bookable_window"
  | "wait_admission"
  | "admission_closed";

export type NewClientBlocker = {
  key: NewClientBlockerKey;
  label: string;
  href: string;
};

export type NewClientReadiness =
  | { status: "ready" }
  | {
      status: "not_ready";
      blockers: NewClientBlocker[];
      nextStep: NewClientBlocker | null;
      unavailable: ReadinessAuthority[];
    }
  | { status: "unknown"; unavailable: ReadinessAuthority[] };

const BLOCKER_ORDER: NewClientBlockerKey[] = [
  "studio_name",
  "booking_link",
  "consultation_service",
  "availability",
  "bookable_window",
  "booking_settings",
  "treatment_consent",
  "wait_admission",
  "admission_closed",
];

const BLOCKERS: Record<NewClientBlockerKey, Omit<NewClientBlocker, "key">> = {
  studio_name: { label: "Studio name is not set.", href: "/settings/studio/details" },
  admission_closed: {
    label: "This studio is not accepting new clients.",
    href: "/settings/booking/link",
  },
  wait_admission: {
    label: "New clients join the waitlist instead of booking directly.",
    href: WAITLIST_PATH,
  },
  booking_link: { label: "Booking link is not set.", href: "/settings/booking/link" },
  booking_settings: {
    label: "Booking settings are incomplete.",
    href: "/settings/booking/window",
  },
  consultation_service: {
    label: "No active consultation service a new client can book.",
    href: "/settings/services",
  },
  availability: {
    label: "No open day in the weekly availability.",
    href: "/settings/availability",
  },
  bookable_window: {
    label: "No open window long enough to fit a consultation.",
    href: "/settings/availability",
  },
  treatment_consent: {
    label: "No live treatment consent form.",
    href: CONSENT_SETTINGS_HREF,
  },
};

export const NEW_CLIENT_BLOCKER_KEYS = Object.keys(
  BLOCKERS,
) as NewClientBlockerKey[];

export const NEW_CLIENT_BLOCKER_AUTHORITIES: Record<
  NewClientBlockerKey,
  ReadinessAuthority[]
> = {
  studio_name: [],
  booking_link: [],
  booking_settings: [],
  wait_admission: ["admission"],
  admission_closed: ["admission"],
  consultation_service: ["services"],
  availability: ["availability"],
  bookable_window: ["services", "availability"],
  treatment_consent: ["treatment_consent"],
};

export const NEW_CLIENT_BLOCKER_PREREQUISITES: Record<
  NewClientBlockerKey,
  NewClientBlockerKey[]
> = {
  studio_name: [],
  booking_link: [],
  booking_settings: [],
  wait_admission: [],
  admission_closed: [],
  consultation_service: [],
  availability: [],
  bookable_window: ["consultation_service", "availability"],
  treatment_consent: [],
};

export type NewClientReadinessEvidence = {
  studio: Pick<
    Studio,
    | "name"
    | "slug"
    | "timezone"
    | "default_appointment_duration_minutes"
    | "buffer_minutes"
    | "public_booking_horizon_months"
  >;
  services: { ok: true; services: Service[] } | { ok: false };
  availability:
    | { ok: true; days: Pick<StudioAvailabilityDefault, "is_open" | "open_time" | "close_time">[] }
    | { ok: false };
  treatmentConsent: TreatmentConsentReadiness;
  admission: NewClientAdmission;
};

function nonEmpty(s: string | null | undefined): boolean {
  return typeof s === "string" && s.trim().length > 0;
}

export function isOpenDay(
  d: Pick<StudioAvailabilityDefault, "is_open" | "open_time" | "close_time">,
): boolean {
  return d.is_open === true && nonEmpty(d.open_time) && nonEmpty(d.close_time);
}

function minutesOfDay(t: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec((t ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function windowFitsDuration(
  d: Pick<StudioAvailabilityDefault, "is_open" | "open_time" | "close_time">,
  durationMinutes: number,
): boolean {
  if (!isOpenDay(d)) return false;
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) return false;
  const open = minutesOfDay(d.open_time);
  const close = minutesOfDay(d.close_time);
  if (open == null || close == null) return false;
  return close - open >= durationMinutes;
}

type BookingEvidence = Pick<NewClientReadinessEvidence, "services" | "availability">;

function bookableHoursBlockerKeys({ services, availability }: BookingEvidence): NewClientBlockerKey[] {
  const keys: NewClientBlockerKey[] = [];
  const bookable = services.ok ? services.services.filter((s) => isBookableByNewClient(s)) : null;
  const openWindows = availability.ok ? availability.days.filter(isOpenDay) : null;
  if (bookable?.length === 0) keys.push("consultation_service");
  if (openWindows?.length === 0) keys.push("availability");
  if (bookable?.length && openWindows?.length) {
    const anyPairFits = openWindows.some((w) =>
      bookable.some((s) => windowFitsDuration(w, s.default_duration_minutes)),
    );
    if (!anyPairFits) keys.push("bookable_window");
  }
  return keys;
}

export type BookingPageSignal =
  | { state: "ready" }
  | { state: "blocked"; label: string; href: string }
  | { state: "closed" }
  | { state: "unknown" };

export function bookingPageSignal(evidence: BookingEvidence & { slug: string | null }): BookingPageSignal {
  const key = nonEmpty(evidence.slug) ? bookableHoursBlockerKeys(evidence)[0] : "booking_link";
  if (key) return { state: "blocked", ...BLOCKERS[key] };
  return evidence.services.ok && evidence.availability.ok ? { state: "ready" } : { state: "unknown" };
}

export function computeNewClientReadiness(
  evidence: NewClientReadinessEvidence,
): NewClientReadiness {
  const { studio, services, availability, treatmentConsent } = evidence;

  const unavailable: ReadinessAuthority[] = [];
  if (!services.ok) unavailable.push("services");
  if (!availability.ok) unavailable.push("availability");
  if (!treatmentConsent.ok) unavailable.push("treatment_consent");
  if (!evidence.admission.ok) unavailable.push("admission");

  const proven: NewClientBlockerKey[] = [];

  const admissionMode = evidence.admission.ok ? evidence.admission.mode : null;
  if (admissionMode === "closed") proven.push("admission_closed");
  if (admissionMode === "waitlist") proven.push("wait_admission");
  const structuralApplies = admissionMode !== "closed";

  if (!nonEmpty(studio.name)) proven.push("studio_name");
  if (!nonEmpty(studio.slug)) proven.push("booking_link");
  if (
    !nonEmpty(studio.timezone) ||
    !isValidTimeZone(studio.timezone) ||
    typeof studio.default_appointment_duration_minutes !== "number" ||
    typeof studio.buffer_minutes !== "number" ||
    typeof studio.public_booking_horizon_months !== "number"
  ) {
    proven.push("booking_settings");
  }
  if (structuralApplies) proven.push(...bookableHoursBlockerKeys({ services, availability }));
  if (treatmentConsent.ok && !treatmentConsent.ready) {
    proven.push("treatment_consent");
  }

  if (proven.length > 0) {
    const blockers = BLOCKER_ORDER.filter((k) => proven.includes(k)).map(
      (key) => ({ key, ...BLOCKERS[key] }),
    );
    return {
      status: "not_ready",
      blockers,
      nextStep: blockers[0] ?? null,
      unavailable,
    };
  }

  if (unavailable.length > 0) return { status: "unknown", unavailable };
  return { status: "ready" };
}

// Constraint: share only within a server render. Booking and mutations still read fresh state.
export const setupServices = cache((studioId: string) => getActiveServices(studioId));
export const setupAvailability = cache(async (studioId: string) =>
  getStudioWideDefaultsSafe(await createClient(), studioId),
);
export const setupConsent = cache((studioId: string) => getTreatmentConsentReadiness(studioId));
export const setupAdmission = cache((id: string, slug: string | null) =>
  getNewClientAdmissionMode({ id, slug }),
);

export async function getNewClientReadiness(
  studio: NewClientReadinessEvidence["studio"] & { id: string },
): Promise<NewClientReadiness> {
  const [services, availability, treatmentConsent, admission] = await Promise.all([
    setupServices(studio.id).then(
      (s) => ({ ok: true, services: s }) as const,
      () => ({ ok: false }) as const,
    ),
    setupAvailability(studio.id).then(
      (days) => ({ ok: true, days }) as const,
      () => ({ ok: false }) as const,
    ),
    setupConsent(studio.id),
    setupAdmission(studio.id, studio.slug),
  ]);

  return computeNewClientReadiness({
    studio,
    services,
    availability,
    treatmentConsent,
    admission,
  });
}
