import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { utcInstantFromLocal } from "@/lib/booking/tz";

afterAll(async () => {
  await closePool();
});
const pg = async (local: string, tz: string) =>
  (await adminQuery(`select to_char((($1::timestamp) at time zone $2) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"') as u`, [local, tz])).rows[0].u as string;

describe("Postgres versus utcInstantFromLocal on skipped times", () => {
  it.each([
    ["America/Toronto", "2027-06-15", "09:30", "2027-06-15T13:30:00.000Z"],
    ["America/Santiago", "2026-09-06", "00:00", "2026-09-06T04:00:00.000Z"],
    ["America/Havana", "2027-03-14", "00:00", "2027-03-14T05:00:00.000Z"],
  ])("both resolve ordinary times and skipped midnight in %s", async (zone, day, time, expected) => {
    expect(await pg(`${day} ${time}`, zone)).toBe(expected);
    expect(utcInstantFromLocal(day, time, zone).toISOString()).toBe(expected);
  });

  it.each([
    ["America/Toronto", "2027-03-14", "02:30", "2027-03-14T07:30:00.000Z", "2027-03-14T06:30:00.000Z"],
    ["Europe/London", "2027-03-28", "01:30", "2027-03-28T01:30:00.000Z", "2027-03-28T00:30:00.000Z"],
    ["Australia/Sydney", "2027-10-03", "02:45", "2027-10-02T16:45:00.000Z", "2027-10-02T15:45:00.000Z"],
    ["Australia/Lord_Howe", "2027-10-03", "02:15", "2027-10-02T15:45:00.000Z", "2027-10-02T15:15:00.000Z"],
  ])("Postgres shifts forward and Hone shifts back for an interior gap in %s", async (zone, day, time, sql, app) => {
    expect(await pg(`${day} ${time}`, zone)).toBe(sql);
    expect(utcInstantFromLocal(day, time, zone).toISOString()).toBe(app);
  });
});
