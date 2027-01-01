import { moneyAmountProblem, parseScaled } from "@/lib/vendor/freshbos/money";

export const KNOWN_CURRENCIES = ["CAD", "USD", "EUR", "GBP", "AUD", "MXN"] as const;

const PREFIX: ReadonlyArray<readonly [string, string]> = [
  ["CA$", "CAD"], ["C$", "CAD"], ["US$", "USD"], ["U$", "USD"], ["A$", "AUD"], ["AU$", "AUD"], ["MX$", "MXN"], ["€", "EUR"], ["£", "GBP"],
];

export type MoneyText =
  | { readonly ok: true; readonly cents: number; readonly currency: string; readonly explicit: boolean }
  | { readonly ok: false; readonly reason: string };

const fail = (reason: string): MoneyText => ({ ok: false, reason });

export function currencyLabel(code: string): string {
  const c = code.toUpperCase();
  return c === "CAD" ? "CA$" : c === "USD" ? "US$" : c === "EUR" ? "€" : c === "GBP" ? "£" : c === "AUD" ? "A$" : c === "MXN" ? "MX$" : `${c} `;
}

// Constraint: a bare $ or number means the studio's currency; an explicit mark is kept, never converted.
export function parseMoneyText(raw: string, studioCurrency: string): MoneyText {
  let t = raw.replace(/[\u2212\u2012\u2013]/g, "-").replace(/\u00a0/g, " ").trim();
  if (t === "") return fail("No amount.");
  let negative = false;
  let currency: string | null = null;
  const mark = (code: string) => {
    if (currency !== null && currency !== code) return false;
    currency = code;
    return true;
  };
  if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1).trim(); }
  if (t.startsWith("-")) { if (negative) return fail("The amount has two minus signs."); negative = true; t = t.slice(1).trim(); }
  const code = /^([A-Za-z]{3})\s*(?=[-$\d.(])|(?<=[\d.)])\s*([A-Za-z]{3})$/;
  for (let guard = 0; guard < 3; guard++) {
    const before = t;
    const hit = code.exec(t);
    if (hit) {
      const c = (hit[1] ?? hit[2])!.toUpperCase();
      if (!(KNOWN_CURRENCIES as readonly string[]).includes(c)) return fail(`The currency ${c} isn't recognised.`);
      if (!mark(c)) return fail("The amount names two different currencies.");
      t = hit[1] ? t.slice(hit[0].length) : t.slice(0, t.length - hit[0].length);
      t = t.trim();
    }
    const pre = PREFIX.find(([p]) => t.toUpperCase().startsWith(p));
    if (pre) {
      if (!mark(pre[1])) return fail("The amount names two different currencies.");
      t = t.slice(pre[0].length).trim();
    }
    if (t.startsWith("-")) { if (negative) return fail("The amount has two minus signs."); negative = true; t = t.slice(1).trim(); }
    if (t.startsWith("$")) t = t.slice(1).trim();
    if (/^\(.*\)$/.test(t)) { if (negative) return fail("The amount has two minus signs."); negative = true; t = t.slice(1, -1).trim(); }
    if (t === before) break;
  }
  if (/[^\d.,]/.test(t)) return fail("The amount couldn't be read.");
  if (/,\d{1,2}$/.test(t) || (t.includes(",") && !/^\d{1,3}(,\d{3})*(\.\d+)?$/.test(t))) return fail("Use a dot for cents, for example 1,234.56.");
  const plain = t.replace(/,/g, "");
  if (plain === "" || moneyAmountProblem(plain)) return fail("The amount couldn't be read.");
  const scaled = parseScaled(plain, 2);
  if (scaled === null) return fail("The amount couldn't be read.");
  const n = Number(scaled);
  if (!Number.isSafeInteger(n)) return fail("The amount is too large.");
  const studio = studioCurrency.toUpperCase();
  if (studio !== "CAD" && studio !== "USD") return fail("Set the studio payment currency before entering amounts.");
  return { ok: true, cents: negative ? -n : n, currency: currency ?? studio, explicit: currency !== null };
}
