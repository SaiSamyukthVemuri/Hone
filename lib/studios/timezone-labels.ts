const CITY_RENAMES: Readonly<Record<string, string>> = {
  "Asia/Calcutta": "Kolkata",
  "Asia/Katmandu": "Kathmandu",
  "Asia/Rangoon": "Yangon",
  "Asia/Saigon": "Ho Chi Minh City",
  "Asia/Ulan_Bator": "Ulaanbaatar",
  "Atlantic/Faeroe": "Faroe",
  "America/Godthab": "Nuuk",
  "Europe/Kiev": "Kyiv",
  "Pacific/Enderbury": "Kanton",
  "Pacific/Ponape": "Pohnpei",
  "Pacific/Truk": "Chuuk",
};

const ABBREVIATIONS_BY_NAME: Readonly<Record<string, readonly string[]>> = {
  "Australian Central Time": ["ACST", "ACDT"],
  "Australian Central Western Time": ["ACWST"],
  "Australian Eastern Time": ["AEST", "AEDT"],
  "Australian Western Time": ["AWST"],
  "Central European Time": ["CET", "CEST"],
  "China Standard Time": ["CST"],
  "Eastern European Time": ["EET", "EEST"],
  "Hong Kong Time": ["HKT"],
  "India Standard Time": ["IST"],
  "Japan Standard Time": ["JST"],
  "Korean Standard Time": ["KST"],
  "New Zealand Time": ["NZST", "NZDT"],
  "Singapore Standard Time": ["SGT"],
  "United Kingdom Time": ["BST"],
  "Western European Time": ["WET", "WEST"],
};

type Described = { label: string; words: readonly string[] };

const cache = new Map<string, Described>();

function zoneNamePart(tz: string, style: "longGeneric" | "short", at: Date): string | null {
  try {
    return (
      new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: style })
        .formatToParts(at)
        .find((p) => p.type === "timeZoneName")?.value ?? null
    );
  } catch {
    return null;
  }
}

const OFFSET_ONLY = /^GMT(?:[+-]\d{1,2}(?::\d{2})?)?$/;

function cityOf(tz: string): string {
  const renamed = CITY_RENAMES[tz];
  if (renamed) return renamed;
  const parts = tz.split("/").map((p) => p.replace(/_/g, " "));
  if (parts.length >= 3) return `${parts[parts.length - 1]}, ${parts[parts.length - 2]}`;
  return parts[parts.length - 1];
}

function describe(tz: string): Described {
  const hit = cache.get(tz);
  if (hit) return hit;
  let described: Described;
  if (tz === "UTC") {
    described = { label: "Coordinated Universal Time (UTC)", words: words("UTC Coordinated Universal Time GMT") };
  } else {
    const year = new Date().getUTCFullYear();
    const generic = zoneNamePart(tz, "longGeneric", new Date());
    const shorts = [new Date(Date.UTC(year, 0, 1)), new Date(Date.UTC(year, 6, 1))]
      .map((d) => zoneNamePart(tz, "short", d))
      .filter((s): s is string => !!s);
    const offset = shorts[0] ? shorts[0].replace(/^GMT/, "UTC") : null;
    const name = generic && !OFFSET_ONLY.test(generic) ? generic : offset && offset !== "UTC" ? offset : "UTC";
    const city = cityOf(tz);
    const abbreviations = [
      ...shorts.filter((s) => !OFFSET_ONLY.test(s) || s === "GMT"),
      ...((generic && ABBREVIATIONS_BY_NAME[generic]) || []),
    ];
    described = {
      label: `${name}, ${city}`,
      words: words([name, city, tz.replace(/[/_]/g, " "), tz, ...abbreviations].join(" ")),
    };
  }
  cache.set(tz, described);
  return described;
}

function words(text: string): string[] {
  return text.toLowerCase().split(/[\s,()]+/).filter(Boolean);
}

export function timezoneLabel(tz: string): string {
  return describe(tz).label;
}

export function filterTimezones(zones: readonly string[], query: string): string[] {
  const terms = words(query);
  if (terms.length === 0) return [...zones];
  return zones.filter((tz) => {
    const own = describe(tz).words;
    return terms.every((t) => own.some((w) => w.startsWith(t)));
  });
}
