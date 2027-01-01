const HOURS = /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*-?\s*(?:h|hrs?|hours?)(?![a-z])/i;
const MINUTES = /(?<![\d.,]|\d\s*(?:[-–]|to)\s*)(\d+)\s*-?\s*(?:min|mins|minutes?)(?![a-z])/i;

export function lengthUnlessNamed(serviceName: string | null | undefined, minutes: number): string | null {
  const hours = serviceName?.match(HOURS)?.[1];
  const named = Number(hours?.replace(",", ".") ?? 0) * 60 + Number(serviceName?.match(MINUTES)?.[1] ?? 0);
  return Math.round(named) === minutes ? null : `${minutes} min`;
}
