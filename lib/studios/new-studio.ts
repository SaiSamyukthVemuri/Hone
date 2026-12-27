import {
  RESERVED_STUDIO_NAME_MESSAGE,
  STUDIO_SLUG_RE,
  isReservedStudioName,
  isReservedStudioSlug,
} from "@/lib/studios/reserved-identity";
import { parseStudioTimezone } from "@/lib/studios/studio-timezone";

export type NewStudioInput = {
  name: string;
  slug: string;
  ownerDisplayName: string;
  ownerEmail: string;
  timezone: string;
  bookingDescription: string | null;
  address: string | null;
};

export type ParseResult =
  | { ok: true; value: NewStudioInput }
  | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parseNewStudioInput(raw: {
  name?: unknown;
  slug?: unknown;
  ownerDisplayName?: unknown;
  ownerEmail?: unknown;
  timezone?: unknown;
  bookingDescription?: unknown;
  address?: unknown;
}): ParseResult {
  const name = str(raw.name);
  if (!name) return { ok: false, error: "Studio name is required." };
  if (isReservedStudioName(name)) return { ok: false, error: RESERVED_STUDIO_NAME_MESSAGE };

  const ownerDisplayName = str(raw.ownerDisplayName);
  if (!ownerDisplayName) {
    return { ok: false, error: "Owner display name is required." };
  }

  const ownerEmail = normalizeEmail(str(raw.ownerEmail));
  if (!ownerEmail) return { ok: false, error: "Owner email is required." };
  if (!EMAIL_RE.test(ownerEmail)) {
    return { ok: false, error: "Owner email is not a valid email address." };
  }

  const slug = str(raw.slug).toLowerCase();
  if (!slug) return { ok: false, error: "Booking slug is required." };
  if (!STUDIO_SLUG_RE.test(slug)) {
    return {
      ok: false,
      error:
        "Booking slug must be lowercase letters, numbers, and hyphens (no spaces), 1–64 characters.",
    };
  }
  if (isReservedStudioSlug(slug)) {
    return { ok: false, error: `Booking slug "${slug}" is reserved.` };
  }

  const tz = parseStudioTimezone(raw.timezone);
  if (!tz.ok) {
    return {
      ok: false,
      error:
        tz.reason === "required"
          ? "Choose the studio timezone."
          : "Hone doesn’t offer that timezone. Choose a timezone from the list.",
    };
  }
  const timezone = tz.value;

  return {
    ok: true,
    value: {
      name,
      slug,
      ownerDisplayName,
      ownerEmail,
      timezone,
      bookingDescription: str(raw.bookingDescription) || null,
      address: str(raw.address) || null,
    },
  };
}
