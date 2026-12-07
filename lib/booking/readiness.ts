import type { Studio } from "@/lib/types/database";

export type ReadinessItemKey =
  | "studio_profile"
  | "booking_link"
  | "visible_service"
  | "availability"
  | "booking_settings"
  | "public_location";

export type ReadinessItem = {
  key: ReadinessItemKey;
  label: string;
  ok: boolean;
  required: boolean;
  href: string;
};

export type BookingReadiness = {
  status: "not_ready" | "ready";
  items: ReadinessItem[];
  publicBookingUrl: string;
};

export const UNAVAILABLE_PUBLIC_BOOKING_MESSAGE =
  "Online booking is not available for this studio yet. Please contact the studio directly.";

type StudioReadinessShape = Pick<
  Studio,
  | "name"
  | "slug"
  | "address"
  | "timezone"
  | "default_appointment_duration_minutes"
  | "buffer_minutes"
  | "public_booking_horizon_months"
>;

export function computeBookingReadiness(opts: {
  studio: StudioReadinessShape;
  activeServicesCount: number;
  openAvailabilityDaysCount: number;
  appOrigin: string;
}): BookingReadiness {
  const {
    studio,
    activeServicesCount,
    openAvailabilityDaysCount,
    appOrigin,
  } = opts;

  const hasStudioName =
    typeof studio.name === "string" && studio.name.trim().length > 0;
  const hasSlug =
    typeof studio.slug === "string" && studio.slug.trim().length > 0;
  const hasService = activeServicesCount >= 1;
  const hasOpenDay = openAvailabilityDaysCount >= 1;
  const hasBookingSettings =
    typeof studio.timezone === "string" &&
    studio.timezone.length > 0 &&
    typeof studio.default_appointment_duration_minutes === "number" &&
    typeof studio.buffer_minutes === "number" &&
    typeof studio.public_booking_horizon_months === "number";
  const hasPublicLocation =
    typeof studio.address === "string" && studio.address.trim().length > 0;

  const items: ReadinessItem[] = [
    {
      key: "studio_profile",
      label: "Studio name set",
      ok: hasStudioName,
      required: true,
      href: "/settings/studio/details",
    },
    {
      key: "booking_link",
      label: "Booking link set",
      ok: hasSlug,
      required: true,
      href: "/settings/booking/link",
    },
    {
      key: "visible_service",
      label: "At least one visible service",
      ok: hasService,
      required: true,
      href: "/settings/services",
    },
    {
      key: "availability",
      label: "Weekly availability configured",
      ok: hasOpenDay,
      required: true,
      href: "/settings/availability",
    },
    {
      key: "booking_settings",
      label: "Booking settings",
      ok: hasBookingSettings,
      required: true,
      href: "/settings/booking/window",
    },
    {
      key: "public_location",
      label: "Public location reviewed",
      ok: hasPublicLocation,
      required: false,
      href: "/settings/booking/window",
    },
  ];

  const allRequiredOk = items.every((it) => !it.required || it.ok);
  const status: "ready" | "not_ready" = allRequiredOk ? "ready" : "not_ready";

  const origin = appOrigin.replace(/\/$/, "");
  const publicBookingUrl = hasSlug ? `${origin}/book/${studio.slug}` : "";

  return { status, items, publicBookingUrl };
}

export function isPubliclyBookable(opts: {
  activeServicesCount: number;
  openAvailabilityDaysCount: number;
}): boolean {
  return opts.activeServicesCount >= 1 && opts.openAvailabilityDaysCount >= 1;
}
