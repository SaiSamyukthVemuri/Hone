import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { utcInstantFromLocal } from "@/lib/booking/tz";

// Current behaviour, pinned while the skipped-hour policy is under review: Postgres and
// utcInstantFromLocal disagree by an hour for wall-clock times the clocks skip in zones west of UTC.
// When the policy changes, update the expected values here in the same change.
afterAll(async () => {
  await closePool();
});
const pg = async (local: string, tz: string) =>
  (await adminQuery(`select to_char((($1::timestamp) at time zone $2) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"') as u`, [local, tz])).rows[0].u as string;
describe("Postgres versus utcInstantFromLocal on skipped times", () => {
  it("agree on an ordinary time and on a skipped time east of UTC", async () => {
    expect(await pg("2027-06-15 09:30", "America/Toronto")).toBe(utcInstantFromLocal("2027-06-15", "09:30", "America/Toronto").toISOString());
    expect(await pg("2027-03-28 01:30", "Europe/London")).toBe(utcInstantFromLocal("2027-03-28", "01:30", "Europe/London").toISOString());
  });
  it("disagree by an hour on a skipped time west of UTC", async () => {
    expect(await pg("2027-03-14 02:30", "America/Toronto")).toBe("2027-03-14T07:30:00.000Z");
    expect(utcInstantFromLocal("2027-03-14", "02:30", "America/Toronto").toISOString()).toBe("2027-03-14T06:30:00.000Z");
    expect(await pg("2026-09-06 00:00", "America/Santiago")).toBe("2026-09-06T04:00:00.000Z");
    expect(utcInstantFromLocal("2026-09-06", "00:00", "America/Santiago").toISOString()).toBe("2026-09-06T03:00:00.000Z");
  });
});
