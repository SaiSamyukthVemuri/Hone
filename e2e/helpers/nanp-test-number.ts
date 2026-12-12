import { randomInt } from "node:crypto";
export function randomNanpTestNumber(areaCode: string): string {
  if (!/^[2-9][0-9]{2}$/.test(areaCode)) throw new Error("area code must be three digits starting 2-9");
  return `+1${areaCode}${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;
}
