import { localDateString, localTimeString12h, utcInstantFromLocal } from "@/lib/booking/tz";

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

export function describeTimezoneChange(from: string, to: string, now: Date): string {
  const fromDay = localDateString(now, from);
  const sample = utcInstantFromLocal(fromDay, "10:00", from);
  const toDay = localDateString(sample, to);
  const dayNote = toDay > fromDay ? " the next day" : toDay < fromDay ? " the previous day" : "";
  return (
    "Existing appointments keep their exact moment in time. " +
    `An appointment at 10:00 AM in ${from} will show as ${localTimeString12h(sample, to)}${dayNote} in ${to}.`
  );
}
