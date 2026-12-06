import { randomInt } from "node:crypto";

// A synthetic North American number for seeds that bind a campaign (0229: ^\+1[2-9][0-9]{2}[2-9][0-9]{6}$). The exchange's first digit is
// drawn from 2-9 and the remaining six digits from 000000-999999, so every draw satisfies the check. Pinned by
// tests/lib/sms/nanp-test-number.test.ts.
export function randomNanpTestNumber(areaCode: string): string {
  if (!/^[2-9][0-9]{2}$/.test(areaCode)) throw new Error("area code must be three digits starting 2-9");
  return `+1${areaCode}${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;
}
