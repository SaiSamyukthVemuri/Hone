/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/shared/money.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: none (verbatim).
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
/**
 * Exact money helpers.
 *
 * Amounts are stored as decimal TEXT (e.g. "12.30") for compatibility with the
 * FreshBooks data model. All arithmetic must happen in integer minor units
 * (cents for a 2-decimal currency) so results never depend on binary floating
 * point: `parseMinor("1.005", 2)` is exactly 101 (half-up), whereas
 * `Math.round(1.005 * 100)` is 100 and `(1.005).toFixed(2)` is "1.00".
 *
 * Rounding is half away from zero ("commercial" rounding), which is what
 * FreshBooks and most invoicing tools use.
 */

export type MoneyInput = string | number | bigint | null | undefined;

const DECIMAL_RE = /^([+-])?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;

/** Minor-unit exponent for an ISO 4217 currency (JPY → 0, KWD → 3, default 2). */
export function currencyDecimals(currencyCode?: string | null): number {
  if (!currencyCode) return 2;
  try {
    const digits = new Intl.NumberFormat("en", {
      style: "currency",
      currency: currencyCode,
    }).resolvedOptions().maximumFractionDigits;
    return typeof digits === "number" ? digits : 2;
  } catch {
    return 2;
  }
}

/** Divide a bigint by 10^shift, rounding half away from zero. */
function roundShift(value: bigint, shift: number): bigint {
  if (shift <= 0) return value * 10n ** BigInt(-shift);
  const divisor = 10n ** BigInt(shift);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  let q = abs / divisor;
  if ((abs % divisor) * 2n >= divisor) q += 1n;
  return negative ? -q : q;
}

/** Divide two bigints rounding half away from zero. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError("Division by zero");
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let q = n / d;
  if ((n % d) * 2n >= d) q += 1n;
  return negative ? -q : q;
}

/**
 * Parse a decimal amount into exact scaled integer units as a bigint, i.e.
 * value × 10^decimals rounded half away from zero. Strings are parsed digit by
 * digit (never through a float). Thousands separators and currency symbols are
 * not accepted; returns null for anything that is not a plain decimal number.
 */
export function parseScaled(value: MoneyInput, decimals = 2): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value * 10n ** BigInt(decimals);
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    // Shortest round-trip representation: 1.005 → "1.005", so it rounds as a human expects.
    text = String(value);
  } else {
    text = value.trim();
  }
  if (!text) return null;
  const match = DECIMAL_RE.exec(text);
  if (!match) return null;
  const [, sign, intPart = "", fracPart = "", expPart] = match;
  if (!intPart && !fracPart) return null;
  const exponent = expPart ? Number(expPart) : 0;
  const digits = BigInt(`${intPart}${fracPart}` || "0");
  // digits × 10^(exponent - fracPart.length) × 10^decimals
  const scale = exponent - fracPart.length + decimals;
  const scaled = scale >= 0 ? digits * 10n ** BigInt(scale) : roundShift(digits, -scale);
  return sign === "-" ? -scaled : scaled;
}

/** Parse a decimal amount into integer minor units. Invalid/empty input → 0. */
export function parseMinor(value: MoneyInput, decimals = 2): number {
  return Number(parseScaled(value, decimals) ?? 0n);
}

/** Format integer minor units as a fixed-decimal string, e.g. 1234 → "12.34", -5 → "-0.05". */
export function formatMinor(minor: number | bigint, decimals = 2): string {
  const value = typeof minor === "bigint" ? minor : BigInt(Math.round(minor));
  const negative = value < 0n;
  const abs = (negative ? -value : value).toString();
  if (decimals <= 0) return `${negative ? "-" : ""}${abs}`;
  const padded = abs.padStart(decimals + 1, "0");
  const out = `${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
  return negative ? `-${out}` : out;
}

/** Normalize any decimal amount to a fixed string with exactly `decimals` places (half-up). */
export function normalizeMoney(value: MoneyInput, decimals = 2): string {
  return formatMinor(parseMinor(value, decimals), decimals);
}

/** Exact sum of decimal amounts, returned as a fixed string. */
export function sumMoney(values: MoneyInput[], decimals = 2): string {
  return formatMinor(
    values.reduce<bigint>((sum, v) => sum + (parseScaled(v, decimals) ?? 0n), 0n),
    decimals,
  );
}

/** Exact `a - b`, returned as a fixed string. */
export function subtractMoney(a: MoneyInput, b: MoneyInput, decimals = 2): string {
  return formatMinor((parseScaled(a, decimals) ?? 0n) - (parseScaled(b, decimals) ?? 0n), decimals);
}

/** Precision used for percentage rates (supports rates like 14.975%). */
const RATE_DECIMALS = 6;

/**
 * Tax on `amountMinor` at `ratePercent` (e.g. "13" or 14.975), in minor units,
 * rounded half away from zero once at the end.
 */
export function percentOfMinor(amountMinor: number, ratePercent: MoneyInput): number {
  const rate = parseScaled(ratePercent, RATE_DECIMALS) ?? 0n;
  if (rate === 0n) return 0;
  return Number(
    divRound(BigInt(Math.round(amountMinor)) * rate, 100n * 10n ** BigInt(RATE_DECIMALS)),
  );
}

/**
 * `amountMinor` plus `percent` of it (a markup), in minor units, rounded half away from zero once:
 * 108.50 + 15% is exactly 124.775, so 12478 cents (never the float 124.77499…).
 */
export function withMarkupMinor(amountMinor: number, percent: MoneyInput): number {
  return Math.round(amountMinor) + percentOfMinor(amountMinor, percent);
}

/**
 * Tax portion already included in a tax-inclusive `grossMinor` at `ratePercent`:
 * gross − gross / (1 + rate/100), rounded half away from zero.
 */
export function inclusiveTaxMinor(grossMinor: number, ratePercent: MoneyInput): number {
  const rate = parseScaled(ratePercent, RATE_DECIMALS) ?? 0n;
  if (rate <= 0n) return 0;
  const gross = BigInt(Math.round(grossMinor));
  const hundred = 100n * 10n ** BigInt(RATE_DECIMALS);
  const net = divRound(gross * hundred, hundred + rate);
  return Number(gross - net);
}

/** Line taxes for one or two tax rates, optionally compounding the second on top of the first. */
export function lineTaxesMinor(
  subtotalMinor: number,
  rate1: MoneyInput,
  rate2: MoneyInput,
  compound = false,
): { tax1: number; tax2: number } {
  const tax1 = percentOfMinor(subtotalMinor, rate1);
  const tax2 = percentOfMinor(compound ? subtotalMinor + tax1 : subtotalMinor, rate2);
  return { tax1, tax2 };
}

/**
 * Unit prices (rates) keep up to this many decimals, e.g. 0.333 or 12.3456. Line amounts and every
 * total are still whole cents: line amount = round2(qty × unit cost), totals are sums of line amounts.
 */
export const UNIT_COST_DECIMALS = 4;
/** Precision used for quantities when computing a line amount. */
export const QTY_DECIMALS = 6;

/**
 * Hourly billable rates (team members, projects, services and the Generate Invoice override) are
 * whole cents, as in FreshBooks, so "1.5 h × $75.56" always multiplies out to the line amount.
 * Invoice and bill line unit prices are separate and keep up to UNIT_COST_DECIMALS.
 */
export const HOURLY_RATE_DECIMALS = 2;

/** Why a typed hourly rate can't be used, or null when it can (blank is fine: no rate). */
export function hourlyRateProblem(value: MoneyInput, label = "the rate"): string | null {
  const text = typeof value === "number" ? String(value) : String(value ?? "").trim();
  if (!text) return null;
  if (!/^\d*(\.\d*)?$/.test(text) || !/\d/.test(text)) return `Enter ${label} as a number.`;
  if ((text.split(".")[1]?.length ?? 0) > HOURLY_RATE_DECIMALS)
    return `Use at most ${HOURLY_RATE_DECIMALS} decimals for ${label}.`;
  return null;
}

/** An hourly rate as stored: rounded half-up to whole cents, never negative (bad input → 0). */
export function normalizeHourlyRate(value: MoneyInput): number {
  const minor = parseMinor(value, HOURLY_RATE_DECIMALS);
  return minor > 0 ? minor / 10 ** HOURLY_RATE_DECIMALS : 0;
}

/** A unit cost rounded to UNIT_COST_DECIMALS, as a number (0.33333 → 0.3333). */
export function normalizeUnitCost(value: MoneyInput): number {
  return Number(parseScaled(value, UNIT_COST_DECIMALS) ?? 0n) / 10 ** UNIT_COST_DECIMALS;
}

/** A unit cost as stored and shown: at least 2 decimals, up to UNIT_COST_DECIMALS (0.333 → "0.333", 5 → "5.00"). */
export function formatUnitCost(value: MoneyInput): string {
  const fixed = formatMinor(parseScaled(value, UNIT_COST_DECIMALS) ?? 0n, UNIT_COST_DECIMALS);
  return fixed.replace(/(\.\d\d\d*?)0+$/, "$1");
}

/**
 * A line amount in minor units: qty × unit cost (unit cost at UNIT_COST_DECIMALS), rounded half away from
 * zero once, to the cent. The one rule every view and the server use.
 */
export function lineAmountMinor(qty: MoneyInput, unitCost: MoneyInput, decimals = 2): number {
  const q = parseScaled(qty, QTY_DECIMALS) ?? 0n;
  const u = parseScaled(unitCost, UNIT_COST_DECIMALS) ?? 0n;
  return Number(divRound(q * u, 10n ** BigInt(QTY_DECIMALS + UNIT_COST_DECIMALS - decimals)));
}

/** The group (thousands) and decimal separators a locale uses, e.g. en-US → "," and ".", de-DE → "." and ",". */
function numberSeparators(locale: string): { group: string; decimal: string } {
  try {
    const parts = new Intl.NumberFormat(locale).formatToParts(1234567.5);
    return {
      group: parts.find((p) => p.type === "group")?.value ?? ",",
      decimal: parts.find((p) => p.type === "decimal")?.value ?? ".",
    };
  } catch {
    return { group: ",", decimal: "." };
  }
}

/**
 * Reads an amount the way a person types it in their locale ("1,250.50" in en-US, "1.250,50" in
 * de-DE, "1 250,50" in fr-FR) and returns a plain decimal string ("1250.50"), or null when it isn't a
 * number. Group separators are only accepted in their proper places (every 3 digits), so an
 * ambiguous "1,25" in en-US is refused instead of silently read as 125. A plain "1250.50" is always
 * accepted. Currency symbols and spaces around the number are ignored.
 */
export function parseLocalizedAmount(
  input: string | number | null | undefined,
  locale = "en-US",
): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? String(input) : null;
  let text = input.trim().replaceAll(/^[^\d+\-.,]+|[^\d.,]+$/g, "");
  if (!text) return null;
  const negative = /^[-−]/.test(text);
  text = text.replace(/^[+\-−]/, "");
  if (/^\d+(\.\d+)?$/.test(text)) return `${negative ? "-" : ""}${text}`;
  const { group, decimal } = numberSeparators(locale);
  // Spaces of any kind are a group separator in locales that group with a space.
  const isSpaceGroup = /\s/.test(group);
  const groupChars = isSpaceGroup
    ? String.raw`[\s\u00a0\u202f]`
    : group.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const decimalChar = decimal.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const grouped = new RegExp(`^(\\d{1,3}(?:${groupChars}\\d{3})+|\\d+)(?:${decimalChar}(\\d+))?$`);
  const m = grouped.exec(text);
  if (!m) return null;
  const intPart = m[1].replaceAll(new RegExp(groupChars, "g"), "");
  return `${negative ? "-" : ""}${intPart}${m[2] !== undefined ? `.${m[2]}` : ""}`;
}

/**
 * The largest amount a payment or a document total can hold (999,999,999.99). Anything above is a
 * typing mistake, and amounts this size still add up exactly in floating point minor units.
 */
export const MAX_MONEY_MINOR = 99_999_999_999;
export const MAX_MONEY_TEXT = "999,999,999.99";

/**
 * Why a money amount someone typed can't be used, or null when it can: not a number, more than two
 * decimal places (150.005 would be stored as one amount and shown as another), or above
 * MAX_MONEY_MINOR. Sign and zero are left to the caller. Float noise from a JSON number
 * (0.1 + 0.2) isn't a third decimal.
 */
export function moneyAmountProblem(value: MoneyInput): string | null {
  const scaled = parseScaled(value, 6);
  if (scaled === null) return "Enter the amount as a number, like 125.50";
  if (scaled % 10_000n !== 0n) return "Enter the amount with no more than 2 decimal places";
  const minor = scaled < 0n ? -scaled / 10_000n : scaled / 10_000n;
  if (minor > BigInt(MAX_MONEY_MINOR)) return `Amounts can be at most ${MAX_MONEY_TEXT}`;
  return null;
}
