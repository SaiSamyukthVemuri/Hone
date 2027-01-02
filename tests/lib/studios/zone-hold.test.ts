import { describe, expect, it, vi } from "vitest";
import { studioTimezoneChoices, studioTimezoneOptions } from "@/lib/studios/studio-timezone";
import { explainsZoneHold, isHeldTimezone, isNewStudio, withoutHeldTimezones } from "@/lib/studios/zone-hold";

vi.mock("server-only", () => ({}));

describe("zones on hold for new studios (HON-268)", () => {
  it("holds every listed zone that keeps the same clock as Vancouver, Edmonton or Winnipeg through 2028", () => {
    const clock = (timeZone: string) => Array.from({ length: 36 }, (_, month) =>
      new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(Date.UTC(2026, month, 15, 12))).join();
    const held = ["America/Vancouver", "America/Edmonton", "America/Winnipeg"].map(clock);
    const sameClock = studioTimezoneChoices("CA").filter((tz) => held.includes(clock(tz)));
    expect(sameClock.length).toBeGreaterThan(2);
    expect(sameClock.filter((tz) => !isHeldTimezone(tz))).toEqual([]);
  });

  it("offers a new studio every other zone, and says why three are missing", () => {
    const all = studioTimezoneChoices("CA"), offered = withoutHeldTimezones(all);
    for (const tz of ["America/Toronto", "America/Halifax", "America/Regina", "America/St_Johns"]) expect(offered).toContain(tz);
    for (const tz of ["America/Vancouver", "America/Edmonton", "America/Winnipeg"]) expect(offered).not.toContain(tz);
    expect(explainsZoneHold(offered)).toBe(true);
    expect(explainsZoneHold(all)).toBe(false);
    expect(explainsZoneHold(studioTimezoneOptions())).toBe(false);
    expect(withoutHeldTimezones(studioTimezoneChoices("US"))).toEqual(studioTimezoneChoices("US"));
    expect(explainsZoneHold(studioTimezoneChoices("US"))).toBe(false);
  });

  it("keeps the zone a studio already has", () => {
    expect(withoutHeldTimezones(["America/Toronto", "America/Vancouver"], "America/Vancouver")).toEqual(["America/Toronto", "America/Vancouver"]);
  });

  it("counts a studio as new from 2 January 2027 only, and never without a date", () => {
    expect(isNewStudio({ created_at: "2027-01-02T00:00:00+00:00" })).toBe(true);
    expect(isNewStudio({ created_at: "2027-01-01T23:59:59.999+00:00" })).toBe(false);
    expect(isNewStudio({})).toBe(false);
    expect(isNewStudio({ created_at: null })).toBe(false);
  });

  it("the operator form leaves them out for a new studio and keeps them when it revises an existing one", async () => {
    const { newStudioZones, wizardZones } = await import("@/app/admin/studios/wizard-zones");
    expect(newStudioZones().CA.map((z) => z.value)).not.toContain("America/Winnipeg");
    expect(wizardZones().CA.map((z) => z.value)).toContain("America/Winnipeg");
  });
});
