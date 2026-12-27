import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";
import { localDateString, localTimeString12h, tzOffsetMinutes, utcInstantFromLocal } from "@/lib/booking/tz";

let canonical: ReadonlySet<string> | null = null;

function canonicalZones(): ReadonlySet<string> {
  if (!canonical) canonical = new Set(["UTC", ...Intl.supportedValuesOf("timeZone")]);
  return canonical;
}

export function studioTimezoneOptions(current?: string | null): string[] {
  const options = [...canonicalZones()].sort();
  if (current && !canonicalZones().has(current)) options.unshift(current);
  return options;
}

// Constraint: tzdb zone.tab names; ICU lists some under an older alias, so each is mapped to the listed spelling.
const COUNTRY_ZONES: Readonly<Record<PaymentCountry, readonly string[]>> = {
  CA: [
    "America/St_Johns", "America/Halifax", "America/Glace_Bay", "America/Moncton", "America/Goose_Bay",
    "America/Blanc-Sablon", "America/Toronto", "America/Iqaluit", "America/Atikokan", "America/Winnipeg",
    "America/Resolute", "America/Rankin_Inlet", "America/Regina", "America/Swift_Current", "America/Edmonton",
    "America/Cambridge_Bay", "America/Inuvik", "America/Creston", "America/Dawson_Creek", "America/Fort_Nelson",
    "America/Whitehorse", "America/Dawson", "America/Vancouver",
  ],
  US: [
    "America/New_York", "America/Detroit", "America/Kentucky/Louisville", "America/Kentucky/Monticello",
    "America/Indiana/Indianapolis", "America/Indiana/Vincennes", "America/Indiana/Winamac", "America/Indiana/Marengo",
    "America/Indiana/Petersburg", "America/Indiana/Vevay", "America/Chicago", "America/Indiana/Tell_City",
    "America/Indiana/Knox", "America/Menominee", "America/North_Dakota/Center", "America/North_Dakota/New_Salem",
    "America/North_Dakota/Beulah", "America/Denver", "America/Boise", "America/Phoenix", "America/Los_Angeles",
    "America/Anchorage", "America/Juneau", "America/Sitka", "America/Metlakatla", "America/Yakutat", "America/Nome",
    "America/Adak", "Pacific/Honolulu",
  ],
};

export function studioTimezoneChoices(country: PaymentCountry | null): string[] {
  if (!country) return studioTimezoneOptions();
  const listed = canonicalZones();
  let sorted: string[] | undefined;
  const zones = COUNTRY_ZONES[country].map((tz) => {
    if (listed.has(tz)) return tz;
    const target = resolvedZone(tz);
    if (!target) return null;

    // Constraint: older ICU lists can include Fort_Wayne, which sorts before its equivalent Indianapolis.
    const unambiguous =
      target === "America/Louisville" ||
      target === "America/Coral_Harbour" ||
      (target === "America/Indianapolis" && !listed.has("America/Fort_Wayne"));
    if (unambiguous && listed.has(target)) return target;

    sorted ??= studioTimezoneOptions();
    return firstListedAlias(target, sorted);
  });
  return [...new Set(zones.filter((tz): tz is string => tz !== null))];
}

export type StudioTimezoneParse =
  | { ok: true; value: string }
  | { ok: false; reason: "required" | "invalid" };

const REGION_ZONE =
  /^(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)(?:\/[A-Z][A-Za-z0-9_+-]*){1,2}$/;

let lowerCased: ReadonlyMap<string, string> | null = null;

function listedSpelling(value: string): string | undefined {
  if (!lowerCased) lowerCased = new Map([...canonicalZones()].map((tz) => [tz.toLowerCase(), tz]));
  return lowerCased.get(value.toLowerCase());
}

function intlAccepts(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function parseStudioTimezone(raw: unknown, current?: string | null): StudioTimezoneParse {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { ok: false, reason: "required" };
  if (value === current || canonicalZones().has(value)) return { ok: true, value };
  const listed = listedSpelling(value);
  if (listed === undefined && REGION_ZONE.test(value) && intlAccepts(value)) return { ok: true, value };
  return { ok: false, reason: "invalid" };
}

export function matchListedTimezone(candidate: string, options: readonly string[]): string | null {
  if (options.includes(candidate)) return candidate;
  const target = resolvedZone(candidate);
  return target ? firstListedAlias(target, options) : null;
}

function firstListedAlias(target: string, options: readonly string[]): string | null {
  const key = ZONE_LINKS.get(target) ?? target;
  return options.find((tz) => {
    const id = resolvedZone(tz);
    return id !== null && (ZONE_LINKS.get(id) ?? id) === key;
  }) ?? null;
}

// Constraint: Intl may preserve the input spelling. Compare linked identifiers, never shared offsets.
const ZONE_LINKS = new Map([
  ["America/Indianapolis", "America/Indiana/Indianapolis"],
  ["America/Fort_Wayne", "America/Indiana/Indianapolis"],
  ["America/Louisville", "America/Kentucky/Louisville"],
  ["America/Coral_Harbour", "America/Atikokan"],
  ["America/Godthab", "America/Nuuk"],
  ["Asia/Calcutta", "Asia/Kolkata"],
  ["Asia/Katmandu", "Asia/Kathmandu"],
  ["Asia/Rangoon", "Asia/Yangon"],
  ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
  ["Asia/Ulan_Bator", "Asia/Ulaanbaatar"],
  ["Atlantic/Faeroe", "Atlantic/Faroe"],
  ["Europe/Kiev", "Europe/Kyiv"],
  ["Pacific/Enderbury", "Pacific/Kanton"],
  ["Pacific/Ponape", "Pacific/Pohnpei"],
  ["Pacific/Truk", "Pacific/Chuuk"],
]);

function resolvedZone(value: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function observesClockChanges(tz: string, year: number): boolean {
  return tzOffsetMinutes(new Date(Date.UTC(year, 0, 1)), tz) !== tzOffsetMinutes(new Date(Date.UTC(year, 6, 1)), tz);
}

function dateLabel(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

export function describeTimezoneChange(from: string, to: string, now: Date): string {
  const fromDay = localDateString(now, from);
  const sample = utcInstantFromLocal(fromDay, "10:00", from);
  const toDay = localDateString(sample, to);
  const dayNote = toDay > fromDay ? " the next day" : toDay < fromDay ? " the previous day" : "";
  const year = Number(fromDay.slice(0, 4));
  const caveat =
    observesClockChanges(from, year) || observesClockChanges(to, year)
      ? " The difference can change when either place changes its clocks."
      : "";
  return (
    "Existing appointments keep their exact moment in time. " +
    `On ${dateLabel(fromDay)}, an appointment at 10:00 AM in ${from} shows as ${localTimeString12h(sample, to)}${dayNote} in ${to}.` +
    caveat
  );
}
