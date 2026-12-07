export type CadAmountParseFailure =
  | "blank"
  // Outside the grammar. Deliberately ONE reason: enumerating "you used
  // scientific notation" versus "you used three decimals" would multiply the
  // practitioner-facing copy without changing what she has to do, which is
  // type an ordinary dollar amount.
  | "malformed"
  // Well-formed, but larger than this payment surface supports.
  | "above_ceiling";

export type CadAmountParse =
  | { ok: true; cents: number }
  | { ok: false; reason: CadAmountParseFailure };

const MAX_INPUT_LENGTH = 32;

const CAD_DECIMAL = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

export function parseCadAmountToCents(
  raw: string,
  ceilingCents: number,
): CadAmountParse {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, reason: "blank" };
  if (trimmed.length > MAX_INPUT_LENGTH) {
    return { ok: false, reason: "malformed" };
  }

  const match = CAD_DECIMAL.exec(trimmed);
  if (!match) return { ok: false, reason: "malformed" };

  const wholeDigits = match[1].replace(/,/g, "");
  const fractionDigits = (match[2] ?? "").padEnd(2, "0");

  const cents = BigInt(wholeDigits) * 100n + BigInt(fractionDigits);
  if (cents > BigInt(ceilingCents)) {
    return { ok: false, reason: "above_ceiling" };
  }

  return { ok: true, cents: Number(cents) };
}

export function formatCadFromCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function centsToAmountInputValue(cents: number): string {
  if (!Number.isFinite(cents) || cents <= 0) return "0.00";
  const whole = Math.trunc(cents / 100);
  const frac = Math.trunc(cents) % 100;
  return `${whole}.${String(frac).padStart(2, "0")}`;
}
