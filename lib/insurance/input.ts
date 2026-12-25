export function minorFrom(text: string): number | null | undefined {
  const t = text.trim().replace(/^\$/, "").replace(/,/g, "");
  if (t === "") return null;
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return undefined;
  const [whole, part = ""] = t.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}
export const minorText = (minor: number | null | undefined) => (minor === null || minor === undefined ? "" : `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`);
export function moneyLabel(minor: number, currency: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")} ${currency.toUpperCase()}`;
}
export function wholeFrom(text: string, max: number): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  return /^\d{1,7}$/.test(t) && Number(t) <= max ? Number(t) : undefined;
}
export function bpsFrom(text: string): number | null | undefined {
  const t = text.trim().replace(/%$/, "");
  if (t === "") return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return undefined;
  const v = Math.round(Number(t) * 100);
  return v <= 10_000 ? v : undefined;
}
export const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function texts(form: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()] as const).filter(([, v]) => v !== ""));
}
