const PLAIN_DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

export function padDecimalText(value: string | null | undefined, decimals: number | null | undefined): string | null {
  if (value == null) return null;
  const m = PLAIN_DECIMAL.exec(value.trim());
  if (!m) return value;
  const want = Number.isInteger(decimals) && (decimals as number) > 0 ? (decimals as number) : 0;
  const frac = m[3] ?? "";
  const padded = frac.length >= want ? frac : frac + "0".repeat(want - frac.length);
  return padded === "" ? `${m[1]}${m[2]}` : `${m[1]}${m[2]}.${padded}`;
}
