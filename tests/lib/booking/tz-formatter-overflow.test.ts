import { expect, it } from "vitest";
import { localDateString, localTimeString, tzOffsetMinutes } from "@/lib/booking/tz";

it("reuses repeated zones after 64 without churning on a scan or isolated misses", () => {
  const last = "Pacific/Honolulu";
  const next = "Asia/Kathmandu";
  const other = "Europe/London";
  const resident = Intl.supportedValuesOf("timeZone").filter((z) => ![last, next, other].includes(z)).slice(0, 63);
  const zones = [...resident, last, next];
  const date = new Date("2026-03-08T07:00:00Z");
  const read = (zone: string) => [localDateString(date, zone), localTimeString(date, zone), tzOffsetMinutes(date, zone)];
  const original = Intl.DateTimeFormat;
  let builds = 0;
  Intl.DateTimeFormat = new Proxy(original, {
    construct(target, args) {
      builds++;
      return Reflect.construct(target, args);
    },
  });
  try {
    const expected = zones.map(read);
    expect(expected[63]).toEqual(["2026-03-07", "21:00", -600]);
    expect(expected[64]).toEqual(["2026-03-08", "12:45", 345]);
    expect(builds).toBe(65 * 3);
    builds = 0;

    expect(zones.map(read)).toEqual(expected);
    expect(builds).toBe(3);
    builds = 0;

    for (let i = 0; i < 4; i++) {
      expect(read(last)).toEqual(expected[63]);
      expect(read(next)).toEqual(expected[64]);
    }
    expect(builds).toBe(4 * 3);
    builds = 0;

    for (let i = 0; i < 10; i++) expect(read(next)).toEqual(expected[64]);
    expect(builds).toBe(3);
    builds = 0;

    expect(resident.map(read)).toEqual(expected.slice(0, 63));
    expect(builds).toBe(0);
    for (let i = 0; i < 10; i++) expect(read(last)).toEqual(expected[63]);
    expect(builds).toBe(2 * 3);

    read(next);
    read(next);
    builds = 0;
    for (let i = 0; i < 16; i++) {
      expect(read(last)).toEqual(expected[63]);
      expect(read(next)).toEqual(expected[64]);
      expect(read(next)).toEqual(expected[64]);
    }
    expect(builds).toBe(16 * 3);
    builds = 0;

    for (const zone of [last, other, last, next, next]) read(zone);
    expect(builds).toBe(3 * 3);
    builds = 0;

    for (let i = 0; i < 32; i++) {
      read(other);
      expect(read(last)).toEqual(expected[63]);
    }
    expect(builds).toBeLessThanOrEqual((32 + 8) * 3);
    builds = 0;
    expect(read(last)).toEqual(expected[63]);
    expect(builds).toBe(0);
  } finally {
    Intl.DateTimeFormat = original;
  }
});
