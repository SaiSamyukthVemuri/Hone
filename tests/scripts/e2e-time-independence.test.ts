import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { timezoneWithLocalMorning } from "../../e2e/helpers/timezone";
const SEED = readFileSync(join(process.cwd(), "e2e/helpers/seed.ts"), "utf8");
function localHour(zone: string, date: Date): number {
  const part = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    hourCycle: "h23",
  })
    .formatToParts(date)
    .find((p) => p.type === "hour");
  return Number(part?.value);
}
describe("timezoneWithLocalMorning", () => {
  it("yields 09:xx studio-local time at every UTC hour of the day", () => {
    for (let h = 0; h < 24; h++) {
      const now = new Date(Date.UTC(2026, 5, 13, h, 30, 0));
      const zone = timezoneWithLocalMorning(now);
      expect(zone, `utc hour ${h}`).toMatch(/^Etc\/GMT[+-]\d{1,2}$/);
      expect(localHour(zone, now), `utc hour ${h} in ${zone}`).toBe(9);
    }
  });
  it("stays within the valid IANA Etc/GMT offset range", () => {
    for (let h = 0; h < 24; h++) {
      const zone = timezoneWithLocalMorning(new Date(Date.UTC(2026, 5, 13, h)));
      const offset = Number(zone.replace("Etc/GMT", ""));
      expect(offset).toBeGreaterThanOrEqual(-12);
      expect(offset).toBeLessThanOrEqual(11);
    }
  });
});
describe("a fixed instant shown as a day in the seeded studio", () => {
  it("the memory spec's previous treatment is 1 January at every hour a run can start", () => {
    const spec = readFileSync(join(process.cwd(), "e2e/point-of-care-memory.spec.ts"), "utf8");
    const at = new Date(/const PREVIOUS_AT = "([^"]+)"/.exec(spec)![1]!);
    for (let h = 0; h < 24; h++) {
      const zone = timezoneWithLocalMorning(new Date(Date.UTC(2026, 5, 13, h)));
      expect(new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at), `utc hour ${h} in ${zone}`).toBe("2026-01-01");
    }
  });
});
describe("seed fixture", () => {
  it("the studio insert uses the morning zone, not a hardcoded timezone", () => {
    expect(SEED).toMatch(/timezoneWithLocalMorning\(\)/);
    expect(SEED).not.toMatch(/'America\/Toronto'/);
  });
  it("availability stays the wide every-day window the slot math assumes", () => {
    expect(SEED).toMatch(/'06:00', '22:00' from generate_series\(0, 6\)/);
  });
});
