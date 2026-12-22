import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { addDays, localDayStartUtc } from "@/lib/booking/tz";

// Day boundaries computed by Postgres (`day::timestamp at time zone tz`, as migration 0384 does for multi-day
// blocks) against localDayStartUtc, which the app's reports and ranges use. Zones whose tzdata differs between
// Node and this Postgres (America/Vancouver, Edmonton, Winnipeg and their aliases, TZ-TIER-01) are left out:
// that is an environment gap, not a rule difference.
afterAll(async () => {
  await closePool();
});

const pg = async (day: string, tz: string) =>
  (await adminQuery(`select to_char(($1::date::timestamp at time zone $2) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"') as u`, [day, tz])).rows[0].u as string;

const app = (day: string, tz: string) => localDayStartUtc(day, tz).toISOString();

describe("Postgres and localDayStartUtc agree on day boundaries", () => {
  it("on every day of 2026 and 2027 in Canadian and US zones, including 23- and 25-hour days", async () => {
    const zones = ["America/Toronto", "America/Halifax", "America/St_Johns", "America/Regina", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"];
    const days: string[] = [];
    for (let d = "2026-01-01"; d < "2028-01-01"; d = addDays(d, 1)) days.push(d);
    for (const tz of zones) {
      const { rows } = await adminQuery(
        `select d::date::text as day, to_char((d::date::timestamp at time zone $1) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"') as u
           from generate_series('2026-01-01'::date, '2027-12-31'::date, interval '1 day') d`,
        [tz],
      );
      expect(rows.length).toBe(days.length);
      for (const r of rows as { day: string; u: string }[]) expect(r.u, `${tz} ${r.day}`).toBe(app(r.day, tz));
    }
  });

  it("where the clock change skips midnight: both start the day at its first instant", async () => {
    for (const [day, tz] of [["2026-09-06", "America/Santiago"], ["2026-03-08", "America/Havana"], ["2026-03-29", "Atlantic/Azores"]]) {
      expect(await pg(day, tz), `${tz} ${day}`).toBe(app(day, tz));
    }
  });

  it("where the clock change repeats midnight: Postgres takes the second midnight, the app the first", async () => {
    // Known gap, outside Canada and the US: a day boundary computed in SQL on these days starts an hour late.
    // Closing it needs a migration (multi-day blocks, 0384), so it is pinned here rather than hidden.
    expect(await pg("2026-10-25", "Atlantic/Azores")).toBe("2026-10-25T01:00:00.000Z");
    expect(app("2026-10-25", "Atlantic/Azores")).toBe("2026-10-25T00:00:00.000Z");
    expect(await pg("2026-11-01", "America/Havana")).toBe("2026-11-01T05:00:00.000Z");
    expect(app("2026-11-01", "America/Havana")).toBe("2026-11-01T04:00:00.000Z");
  });
});
