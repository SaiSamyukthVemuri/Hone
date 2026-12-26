import { SUPPORTED_JURISDICTIONS } from "@/lib/billing/jurisdiction-setup";
import { PLANS, parsePlanKey, type PlanKey } from "@/lib/subscriptions/plans";
import { addDays, localDateString } from "@/lib/booking/tz";
import { parseNewStudioInput } from "@/lib/studios/new-studio";
import { isRegionOf } from "./regions";

export const ARRANGEMENTS = {
  complimentary: { label: "Complimentary, no end date", hint: "Full access to the plan. Nothing to pay and no card." },
  free_until: { label: "Free until a date", hint: "Full access through a last free day. Nothing is charged after it by itself." },
  grandfathered: { label: "Grandfathered", hint: "Keeps the free access of an earlier arrangement with Hone." },
  internal: { label: "Internal or demonstration", hint: "A studio Hone runs for itself. Nothing to pay." },
} as const;
export type Arrangement = keyof typeof ARRANGEMENTS;
export const ARRANGEMENT_KEYS = Object.keys(ARRANGEMENTS) as Arrangement[];
export const LATER_ARRANGEMENTS = "standard paid subscription, free trial, discount, introductory payment, founding price and scheduled paid start";

export const CHECKOUT_OPEN = "This person is paying for a Hone plan right now, or just did. Wait 35 minutes and try again, so that payment cannot go to this studio.";
export const GRACE_DAYS = 7;
export const INVITATION_DAYS = 14;

export type Offer = {
  plan: PlanKey;
  practitioners: number;
  receptionists: number;
  arrangement: Arrangement;
  freeThrough: string | null;
};

export type StudioForm = {
  name: string;
  slug: string;
  ownerFirstName: string;
  ownerLastName: string;
  ownerEmail: string;
  ownerPhone: string;
  country: string;
  region: string;
  address: string;
  timezone: string;
  expectedGoLive: string;
  acquisitionSource: string;
  internalNotes: string;
  guidedSetup: boolean;
  plan: string;
  customSeats: boolean;
  practitioners: string;
  receptionists: string;
  arrangement: string;
  freeThrough: string;
};
export type StudioField = keyof StudioForm;

export function offerFields(offer: Offer): Pick<StudioForm, "plan" | "customSeats" | "practitioners" | "receptionists" | "arrangement" | "freeThrough"> {
  const seats = PLANS[offer.plan];
  return {
    plan: offer.plan, customSeats: offer.practitioners !== seats.practitionerLimit || offer.receptionists !== seats.receptionistLimit,
    practitioners: String(offer.practitioners), receptionists: String(offer.receptionists), arrangement: offer.arrangement, freeThrough: offer.freeThrough ?? "",
  };
}

export const FREE_DAYS_MAX = 5 * 365;
export function lastFreeDay(days: string, timezone: string, now: Date): string | null {
  const count = /^\d{1,4}$/.test(days) ? Number(days) : 0;
  return timezone && count >= 1 && count <= FREE_DAYS_MAX ? addDays(localDateString(now, timezone), count) : null;
}
export type FieldErrors = Partial<Record<StudioField, string>>;

export const EMPTY_FORM: StudioForm = {
  name: "", slug: "", ownerFirstName: "", ownerLastName: "", ownerEmail: "", ownerPhone: "", country: "", region: "", address: "",
  timezone: "", expectedGoLive: "", acquisitionSource: "", internalNotes: "", guidedSetup: true, plan: "", customSeats: false,
  practitioners: "", receptionists: "", arrangement: "", freeThrough: "",
};

export const STEPS = [
  { key: "studio", label: "Studio" },
  { key: "plan", label: "Plan" },
  { key: "arrangement", label: "Arrangement" },
  { key: "activation", label: "Payment" },
  { key: "review", label: "Review" },
] as const;
const STEP_OF: Partial<Record<StudioField, number>> = { plan: 1, customSeats: 1, practitioners: 1, receptionists: 1, arrangement: 2, freeThrough: 2 };
export const stepOf = (field: StudioField): number => STEP_OF[field] ?? 0;

const LIMITS: Partial<Record<StudioField, number>> = {
  name: 120, ownerFirstName: 80, ownerLastName: 80, ownerEmail: 254, ownerPhone: 40, address: 300, acquisitionSource: 200, internalNotes: 4000,
};

export function readForm(raw: unknown): StudioForm {
  const from = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const form = { ...EMPTY_FORM } as Record<StudioField, string | boolean>;
  for (const key of Object.keys(EMPTY_FORM) as StudioField[]) {
    const value = from[key];
    if (typeof value === typeof EMPTY_FORM[key]) form[key] = typeof value === "string" ? value.slice(0, 5000) : (value as boolean);
  }
  return form as StudioForm;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function isCalendarDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function planSeats(form: Pick<StudioForm, "plan" | "customSeats" | "practitioners" | "receptionists">): { practitioners: number; receptionists: number } | null {
  const plan = parsePlanKey(form.plan);
  if (!plan) return null;
  if (!form.customSeats) return { practitioners: PLANS[plan].practitionerLimit, receptionists: PLANS[plan].receptionistLimit };
  if (!/^\d{1,2}$/.test(form.practitioners) || !/^\d{1,2}$/.test(form.receptionists)) return null;
  const seats = { practitioners: Number(form.practitioners), receptionists: Number(form.receptionists) };
  return seats.practitioners >= 1 && seats.practitioners <= 50 && seats.receptionists <= 50 ? seats : null;
}

export type StudioDetails = {
  name: string;
  slug: string;
  owner_first_name: string;
  owner_last_name: string;
  owner_email: string;
  owner_phone: string | null;
  business_country: "US" | "CA";
  region: string;
  address: string | null;
  timezone: string;
  expected_go_live: string | null;
  acquisition_source: string | null;
  internal_notes: string | null;
  guided_setup: boolean;
};
export type ParsedStudio = { details: StudioDetails; offer: Offer };

export function parseStudioForm(raw: StudioForm, now: Date): { ok: true; value: ParsedStudio } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const form = readForm(raw);
  for (const key of Object.keys(form) as StudioField[]) {
    const value = form[key];
    if (typeof value === "string") (form as Record<string, unknown>)[key] = value.trim();
    const limit = LIMITS[key];
    if (limit && typeof value === "string" && value.trim().length > limit) errors[key] = `Use at most ${limit} characters.`;
  }

  if (!form.ownerFirstName) errors.ownerFirstName = "Enter the owner's first name.";
  if (!form.ownerLastName) errors.ownerLastName = "Enter the owner's last name.";
  const valid = { name: "Example", slug: "example", ownerDisplayName: "Example", ownerEmail: "a@example.test", timezone: "UTC" };
  const check = (field: "name" | "slug" | "ownerEmail" | "timezone") => {
    const result = parseNewStudioInput({ ...valid, [field]: form[field] });
    if (!result.ok) errors[field] ??= result.error.replace("Booking slug", "Booking address");
    return result.ok ? result.value[field] : "";
  };
  const name = check("name"), slug = check("slug"), ownerEmail = check("ownerEmail"), timezone = check("timezone");
  if (form.ownerPhone && !/^[+()\d][\d\s().+x-]{4,39}$/i.test(form.ownerPhone)) errors.ownerPhone = "Enter a phone number, or leave it empty.";

  const country = SUPPORTED_JURISDICTIONS.find((pair) => pair.country === form.country)?.country;
  if (!country) errors.country = "Choose the business country.";
  else if (!isRegionOf(country, form.region)) errors.region = country === "CA" ? "Choose the province or territory." : "Choose the state.";
  if (form.expectedGoLive && !isCalendarDate(form.expectedGoLive)) errors.expectedGoLive = "Enter a date, or leave it empty.";

  const plan = parsePlanKey(form.plan);
  const seats = planSeats(form);
  if (!plan) errors.plan = "Choose a plan.";
  else if (!seats) {
    if (!/^([1-9]|[1-4]\d|50)$/.test(form.practitioners)) errors.practitioners = "Enter 1 to 50.";
    if (!/^(\d|[1-4]\d|50)$/.test(form.receptionists)) errors.receptionists = "Enter 0 to 50.";
  }

  const arrangement = ARRANGEMENT_KEYS.find((key) => key === form.arrangement);
  if (!arrangement) errors.arrangement = "Choose an arrangement.";
  if (arrangement === "free_until") {
    if (!isCalendarDate(form.freeThrough)) errors.freeThrough = "Enter the last free day.";
    else if (timezone && form.freeThrough < localDateString(now, timezone)) errors.freeThrough = "The last free day cannot be in the past.";
    else if (form.freeThrough > addDays(now.toISOString().slice(0, 10), 5 * 366)) errors.freeThrough = "Use a date within five years, or choose complimentary.";
  }

  if (Object.keys(errors).length > 0 || !country || !plan || !seats || !arrangement) return { ok: false, errors };
  return {
    ok: true,
    value: {
      details: {
        name, slug, owner_first_name: form.ownerFirstName, owner_last_name: form.ownerLastName, owner_email: ownerEmail,
        owner_phone: form.ownerPhone || null, business_country: country, region: form.region, address: form.address || null, timezone,
        expected_go_live: form.expectedGoLive || null, acquisition_source: form.acquisitionSource || null,
        internal_notes: form.internalNotes || null, guided_setup: form.guidedSetup,
      },
      offer: { plan, ...seats, arrangement, freeThrough: arrangement === "free_until" ? form.freeThrough : null },
    },
  };
}

export function suggestSlug(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}
