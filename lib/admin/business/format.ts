import { amountOf, type Figure } from "./definitions";

const group = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
export function moneyText(cents: number, { sign = false, exact = false }: { sign?: boolean; exact?: boolean } = {}): string {
  const abs = Math.abs(cents);
  const rest = abs % 100;
  const text = `$${group(Math.trunc(abs / 100))}${rest || exact ? "." + String(rest).padStart(2, "0") : ""}`;
  return (cents < 0 ? "−" : sign && cents > 0 ? "+" : "") + text;
}
export const figureText = (figure: Figure): string => { const cents = amountOf(figure); return cents === null ? "Unknown" : moneyText(cents); };
export const percentText = (value: number, sign = false) => `${value < 0 ? "−" : sign && value > 0 ? "+" : ""}${Math.abs(value).toFixed(1)}%`;
export const countText = (n: number, one: string, many = one + "s") => `${group(n)} ${n === 1 ? one : many}`;

const MONTH_DAYS = 30.44;
export function tenureText(days: number): string {
  if (days < 60) return countText(days, "day");
  const months = Math.floor(days / MONTH_DAYS);
  return months < 24 ? countText(months, "month") : countText(Math.floor(months / 12), "year") + (months % 12 > 0 ? " " + countText(months % 12, "month") : "");
}

const COUNTRY: Record<string, string> = { CA: "Canada", US: "United States" };
const PROVINCE: Record<string, string> = {
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador", NS: "Nova Scotia", NT: "Northwest Territories",
  NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island", QC: "Quebec", SK: "Saskatchewan", YT: "Yukon",
};
let states: Intl.DisplayNames | null = null;
export function placeName(place: string): string {
  if (place.startsWith("Region ")) return place;
  const [country, part] = place.split("-");
  const nation = COUNTRY[country!] ?? (states ??= new Intl.DisplayNames(["en"], { type: "region" })).of(country!) ?? country!;
  return part ? `${country === "CA" ? PROVINCE[part] ?? part : part}, ${nation}` : nation;
}
