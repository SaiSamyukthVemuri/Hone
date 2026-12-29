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

const US_EASTERN = [
  "America/New_York", "America/Toronto", "America/Detroit", "America/Montreal", "America/Nipigon",
  "America/Thunder_Bay", "America/Iqaluit", "America/Nassau", "America/Indianapolis",
  "America/Indiana/Indianapolis", "America/Indiana/Marengo", "America/Indiana/Petersburg",
  "America/Indiana/Vevay", "America/Indiana/Vincennes", "America/Indiana/Winamac", "America/Louisville",
  "America/Kentucky/Louisville", "America/Kentucky/Monticello", "America/Port-au-Prince", "America/Grand_Turk",
];
const US_CENTRAL = [
  "America/Chicago", "America/Winnipeg", "America/Rainy_River", "America/Rankin_Inlet", "America/Resolute",
  "America/Matamoros", "America/Menominee", "America/Indiana/Knox", "America/Indiana/Tell_City",
  "America/North_Dakota/Beulah", "America/North_Dakota/Center", "America/North_Dakota/New_Salem",
  "America/Ojinaga",
];
const US_MOUNTAIN = [
  "America/Denver", "America/Edmonton", "America/Boise", "America/Cambridge_Bay", "America/Inuvik",
  "America/Yellowknife", "America/Ciudad_Juarez",
];
const US_PACIFIC = ["America/Los_Angeles", "America/Vancouver", "America/Tijuana"];
const ALASKA = ["America/Anchorage", "America/Juneau", "America/Sitka", "America/Nome", "America/Yakutat", "America/Metlakatla"];
const ATLANTIC = ["America/Halifax", "America/Glace_Bay", "America/Moncton", "America/Goose_Bay", "Atlantic/Bermuda", "America/Thule"];
const CENTRAL_EUROPE = [
  "Europe/Paris", "Europe/Berlin", "Europe/Madrid", "Europe/Rome", "Europe/Amsterdam", "Europe/Brussels",
  "Europe/Vienna", "Europe/Zurich", "Europe/Stockholm", "Europe/Oslo", "Europe/Copenhagen", "Europe/Warsaw",
  "Europe/Prague", "Europe/Budapest", "Europe/Belgrade", "Europe/Zagreb", "Europe/Ljubljana", "Europe/Bratislava",
  "Europe/Luxembourg", "Europe/Monaco", "Europe/Malta", "Europe/Andorra", "Europe/Gibraltar", "Europe/Tirane",
  "Europe/Sarajevo", "Europe/Skopje", "Europe/Podgorica", "Europe/Vaduz", "Europe/San_Marino", "Europe/Vatican",
  "Europe/Busingen", "Africa/Ceuta", "Arctic/Longyearbyen",
];
const EASTERN_EUROPE = [
  "Europe/Athens", "Europe/Helsinki", "Europe/Kiev", "Europe/Kyiv", "Europe/Bucharest", "Europe/Sofia",
  "Europe/Riga", "Europe/Tallinn", "Europe/Vilnius", "Europe/Chisinau", "Europe/Mariehamn", "Europe/Uzhgorod",
  "Europe/Zaporozhye", "Asia/Beirut", "Asia/Nicosia", "Europe/Nicosia", "Asia/Famagusta", "Africa/Cairo",
  "Asia/Gaza", "Asia/Hebron",
];
const AUSTRALIA_EAST_DST = [
  "Australia/Sydney", "Australia/Melbourne", "Australia/Hobart", "Australia/Canberra", "Australia/Currie",
  "Australia/ACT", "Australia/NSW", "Australia/Victoria", "Australia/Tasmania", "Antarctica/Macquarie",
];
const AUSTRALIA_CENTRAL_DST = ["Australia/Adelaide", "Australia/Broken_Hill", "Australia/South", "Australia/Yancowinna"];
const NEW_ZEALAND = ["Pacific/Auckland", "Antarctica/McMurdo", "Antarctica/South_Pole"];

// Constraint: abbreviations are curated here, never read from Intl; ICU names differ by version.
export const ZONES_BY_ABBREVIATION: Readonly<Record<string, readonly string[]>> = {
  EST: [...US_EASTERN, "America/Panama", "America/Jamaica", "America/Cancun", "America/Cayman", "America/Atikokan"],
  EDT: US_EASTERN,
  CST: [
    ...US_CENTRAL, "America/Regina", "America/Swift_Current", "America/Mexico_City", "America/Monterrey",
    "America/Merida", "America/Bahia_Banderas", "America/Chihuahua", "America/Belize", "America/Costa_Rica",
    "America/El_Salvador", "America/Guatemala", "America/Tegucigalpa", "America/Managua",
    "Asia/Shanghai", "Asia/Taipei", "Asia/Macau",
  ],
  CDT: US_CENTRAL,
  MST: [...US_MOUNTAIN, "America/Phoenix", "America/Hermosillo", "America/Mazatlan", "America/Creston", "America/Dawson_Creek", "America/Fort_Nelson", "America/Whitehorse", "America/Dawson"],
  MDT: US_MOUNTAIN,
  PST: US_PACIFIC,
  PDT: US_PACIFIC,
  AKST: ALASKA,
  AKDT: ALASKA,
  HST: ["Pacific/Honolulu", "America/Adak"],
  HDT: ["America/Adak"],
  AST: [
    ...ATLANTIC, "America/Puerto_Rico", "America/Santo_Domingo", "America/Barbados", "America/Martinique",
    "America/Port_of_Spain", "America/St_Thomas", "America/Anguilla", "America/Antigua", "America/Aruba",
    "America/Curacao", "America/Dominica", "America/Grenada", "America/Guadeloupe", "America/Montserrat",
    "America/St_Kitts", "America/St_Lucia", "America/St_Vincent", "America/Tortola",
  ],
  ADT: ATLANTIC,
  NST: ["America/St_Johns"],
  NDT: ["America/St_Johns"],
  GMT: [
    "Europe/London", "Europe/Dublin", "Europe/Guernsey", "Europe/Isle_of_Man", "Europe/Jersey",
    "Africa/Abidjan", "Africa/Accra", "Africa/Dakar", "Africa/Bamako", "Africa/Banjul", "Africa/Conakry",
    "Africa/Freetown", "Africa/Lome", "Africa/Monrovia", "Africa/Nouakchott", "Africa/Ouagadougou",
    "Atlantic/Reykjavik", "Atlantic/St_Helena",
  ],
  BST: ["Europe/London", "Europe/Guernsey", "Europe/Isle_of_Man", "Europe/Jersey"],
  IST: ["Asia/Kolkata", "Asia/Calcutta", "Europe/Dublin"],
  WET: ["Europe/Lisbon", "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Faroe", "Atlantic/Faeroe"],
  CET: [...CENTRAL_EUROPE, "Africa/Algiers", "Africa/Tunis"],
  CEST: CENTRAL_EUROPE,
  EET: [...EASTERN_EUROPE, "Africa/Tripoli", "Europe/Kaliningrad"],
  EEST: EASTERN_EUROPE,
  MSK: ["Europe/Moscow", "Europe/Simferopol", "Europe/Kirov", "Europe/Volgograd", "Europe/Minsk"],
  SAST: ["Africa/Johannesburg", "Africa/Maseru", "Africa/Mbabane"],
  GST: ["Asia/Dubai", "Asia/Muscat"],
  PKT: ["Asia/Karachi"],
  NPT: ["Asia/Kathmandu", "Asia/Katmandu"],
  ICT: ["Asia/Bangkok", "Asia/Ho_Chi_Minh", "Asia/Saigon", "Asia/Phnom_Penh", "Asia/Vientiane"],
  WIB: ["Asia/Jakarta", "Asia/Pontianak"],
  SGT: ["Asia/Singapore"],
  HKT: ["Asia/Hong_Kong"],
  JST: ["Asia/Tokyo"],
  KST: ["Asia/Seoul", "Asia/Pyongyang"],
  AWST: ["Australia/Perth", "Australia/West"],
  ACWST: ["Australia/Eucla"],
  ACST: [...AUSTRALIA_CENTRAL_DST, "Australia/Darwin", "Australia/North"],
  ACDT: AUSTRALIA_CENTRAL_DST,
  AEST: [...AUSTRALIA_EAST_DST, "Australia/Brisbane", "Australia/Lindeman", "Australia/Queensland"],
  AEDT: AUSTRALIA_EAST_DST,
  LHST: ["Australia/Lord_Howe", "Australia/LHI"],
  LHDT: ["Australia/Lord_Howe", "Australia/LHI"],
  NZST: NEW_ZEALAND,
  NZDT: NEW_ZEALAND,
  UTC: ["UTC"],
};

const KNOWN_ABBREVIATIONS = new Set(Object.keys(ZONES_BY_ABBREVIATION).map((a) => a.toLowerCase()));

let abbreviationsByZone: ReadonlyMap<string, readonly string[]> | null = null;

function abbreviationsOf(tz: string): readonly string[] {
  if (!abbreviationsByZone) {
    const map = new Map<string, string[]>();
    for (const [abbreviation, zones] of Object.entries(ZONES_BY_ABBREVIATION)) {
      for (const zone of zones) map.set(zone, [...(map.get(zone) ?? []), abbreviation.toLowerCase()]);
    }
    abbreviationsByZone = map;
  }
  return abbreviationsByZone.get(tz) ?? [];
}

export type TimezoneOption = {
  value: string;
  label: string;
  words: string[];
  abbreviations: string[];
};

const cache = new Map<string, TimezoneOption>();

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

function labelOf(tz: string): string {
  if (tz === "UTC") return "Coordinated Universal Time (UTC)";
  let name = zoneNamePart(tz, "longGeneric", new Date());
  if (!name || OFFSET_ONLY.test(name)) {
    const january = zoneNamePart(tz, "short", new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1)));
    name = january ? january.replace(/^GMT/, "UTC") : "UTC";
  }
  return `${name}, ${cityOf(tz)}`;
}

function optionFor(tz: string): TimezoneOption {
  const hit = cache.get(tz);
  if (hit) return hit;
  const option = makeOption(tz, labelOf(tz));
  cache.set(tz, option);
  return option;
}

function makeOption(tz: string, label: string): TimezoneOption {
  return {
    value: tz,
    label,
    words: words([label, tz.replace(/[/_]/g, " "), tz].join(" ")),
    abbreviations: [...abbreviationsOf(tz)],
  };
}

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[\s,()]+/).filter(Boolean))];
}

export function timezoneLabel(tz: string): string {
  return optionFor(tz).label;
}

export function timezoneOptions(zones: readonly string[]): TimezoneOption[] {
  return zones.map((tz) => ({ ...optionFor(tz) }));
}

// Constraint: Only supplied zones are selectable. The display labels never populate the runtime formatter cache.
export function timezoneOptionsFromLabels(zones: readonly string[], labels: Readonly<Record<string, string>>): TimezoneOption[] {
  return zones.map(tz => Object.hasOwn(labels, tz) ? makeOption(tz, labels[tz]) : { ...optionFor(tz) });
}

function termScore(option: TimezoneOption, term: string): number {
  if (option.abbreviations.includes(term) || option.words.includes(term)) return 2;
  if (KNOWN_ABBREVIATIONS.has(term)) return 0;
  return option.words.some((w) => w.startsWith(term)) ? 1 : 0;
}

export function filterTimezoneOptions(options: readonly TimezoneOption[], query: string): TimezoneOption[] {
  const terms = words(query);
  if (terms.length === 0) return [...options];
  const scored: { option: TimezoneOption; score: number; index: number }[] = [];
  options.forEach((option, index) => {
    let score = 0;
    for (const term of terms) {
      const s = termScore(option, term);
      if (s === 0) return;
      score += s;
    }
    scored.push({ option, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((s) => s.option);
}

export function filterTimezones(zones: readonly string[], query: string): string[] {
  return filterTimezoneOptions(timezoneOptions(zones), query).map((o) => o.value);
}
