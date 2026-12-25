import { TAX_PLACES, taxPlace } from "@/lib/subscriptions/tax-places";

const OTHER_REGIONS: Record<string, string> = {
  "US-DE": "Delaware", "US-MT": "Montana", "US-NH": "New Hampshire", "US-OR": "Oregon", "CA-AB": "Alberta", "CA-NB": "New Brunswick", "CA-NL": "Newfoundland and Labrador",
  "CA-NS": "Nova Scotia", "CA-NT": "Northwest Territories", "CA-NU": "Nunavut", "CA-ON": "Ontario", "CA-PE": "Prince Edward Island", "CA-YT": "Yukon",
};
export const countryName = (code: string) => (code === "ZZ" ? "Place not known" : /^[A-Z]{2}$/.test(code) ? new Intl.DisplayNames("en", { type: "region" }).of(code) ?? code : code);
export function placeName(key: string): string {
  const [country, region] = key.split("-");
  if (!region) return countryName(country!);
  return taxPlace(key)?.name ?? OTHER_REGIONS[key] ?? `${region}, ${countryName(country!)}`;
}
export const countryOf = (key: string) => key.split("-")[0]!;
export type PlaceChoice = { key: string; name: string; country: boolean };
export function placeChoices(keys: readonly string[]): PlaceChoice[] {
  const countries = [...new Set(keys.map(countryOf))].sort((a, b) => countryName(a).localeCompare(countryName(b)));
  return countries.flatMap((country) => [
    { key: country, name: countryName(country), country: true },
    ...[...new Set(keys)].filter((k) => k !== country && countryOf(k) === country).map((key) => ({ key, name: placeName(key), country: false })).sort((a, b) => a.name.localeCompare(b.name)),
  ]);
}
export const REGISTRATION_PLACES = TAX_PLACES.map(({ key, name, country, tax }) => ({ key, name: key === "CA" ? "Canada" : `${name}, ${country === "CA" ? "Canada" : "United States"}`, tax }));
