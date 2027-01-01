import { beforeEach, describe, expect, it, vi } from "vitest";

describe("per-zone formatter limit", () => {
  const last = "Pacific/Honolulu";
  const next = "Asia/Kathmandu";
  const other = "Europe/London";
  const resident = Intl.supportedValuesOf("timeZone").filter((z) => ![last, next, other].includes(z)).slice(0, 63);
  const zones = [...resident, last, next];
  const date = new Date("2026-03-08T07:00:00Z");

  let builds = 0;
  let read: (zone: string) => [string, string, number];

  beforeEach(async () => {
    vi.resetModules();
    const { localDateString, localTimeString, tzOffsetMinutes } = await import("@/lib/booking/tz");
    read = (zone) => [localDateString(date, zone), localTimeString(date, zone), tzOffsetMinutes(date, zone)];
    builds = 0;
    const original = Intl.DateTimeFormat;
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) {
        builds++;
        return Reflect.construct(target, args);
      },
    });
    return () => {
      Intl.DateTimeFormat = original;
    };
  });

  it("reuses repeated zones after 64 without churning on a scan or isolated misses", () => {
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
  });

  it.each([
    { name: "repeated pairs", cycle: [next, next, last, last] },
    {
      name: "eight interrupted returns",
      cycle: [next, next, ...Array.from({ length: 15 }, (_, i) => i % 2 ? other : last)],
    },
  ])("limits extra builds during $name and admits the next hot zone", ({ cycle }) => {
    const fixed = resident.map(read);
    const original = read(last);

    builds = 0;
    const rounds = 12;
    const missesPerRound = cycle.filter((zone) => zone !== last).length;
    for (let i = 0; i < rounds; i++) cycle.forEach(read);
    expect(builds).toBe((rounds * missesPerRound + 8) * 3);
    builds = 0;

    for (let i = 0; i < 7; i++) read(other);
    expect(read(last)).toEqual(original);
    expect(builds).toBe(7 * 3);
    builds = 0;

    for (let i = 0; i < 20; i++) read(other);
    expect(resident.map(read)).toEqual(fixed);
    expect(builds).toBe(8 * 3);
    builds = 0;

    for (let i = 0; i < 3; i++) expect(read(last)).toEqual(original);
    expect(builds).toBe(2 * 3);
  });
});
