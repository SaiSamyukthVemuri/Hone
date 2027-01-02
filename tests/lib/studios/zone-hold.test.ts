import { describe, expect, it, vi } from "vitest";
import { studioTimezoneChoices, studioTimezoneOptions } from "@/lib/studios/studio-timezone";
import { explainsZoneHold, isHeldTimezone, withoutHeldTimezones } from "@/lib/studios/zone-hold";

vi.mock("server-only", () => ({}));

describe("zones on hold (HON-268)", () => {
  it("holds every listed zone that keeps the same clock as Vancouver, Edmonton or Winnipeg through 2028", () => {
    const clock = (timeZone: string) => Array.from({ length: 36 }, (_, month) =>
      new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(Date.UTC(2026, month, 15, 12))).join();
    const held = ["America/Vancouver", "America/Edmonton", "America/Winnipeg"].map(clock);
    const sameClock = studioTimezoneChoices("CA").filter((tz) => held.includes(clock(tz)));
    expect(sameClock.length).toBeGreaterThan(2);
    expect(sameClock.filter((tz) => !isHeldTimezone(tz))).toEqual([]);
  });

  it("offers every other zone, and says why three are missing", () => {
    const all = studioTimezoneChoices("CA"), offered = withoutHeldTimezones(all);
    for (const tz of ["America/Toronto", "America/Halifax", "America/Regina", "America/St_Johns"]) expect(offered).toContain(tz);
    for (const tz of ["America/Vancouver", "America/Edmonton", "America/Winnipeg"]) expect(offered).not.toContain(tz);
    expect(explainsZoneHold(offered)).toBe(true);
    expect(explainsZoneHold(all)).toBe(false);
    expect(explainsZoneHold(studioTimezoneOptions())).toBe(false);
    expect(withoutHeldTimezones(studioTimezoneChoices("US"))).toEqual(studioTimezoneChoices("US"));
    expect(explainsZoneHold(studioTimezoneChoices("US"))).toBe(false);
  });

  it("holds a zone however its name is written", () => {
    expect(isHeldTimezone("America/YELLOWKNIFE")).toBe(true);
  });

  it("keeps the zone a studio already has", () => {
    expect(explainsZoneHold(withoutHeldTimezones(studioTimezoneChoices("CA"), "America/Vancouver"))).toBe(true);
    expect(withoutHeldTimezones(["America/Toronto", "America/Vancouver"], "America/Vancouver")).toEqual(["America/Toronto", "America/Vancouver"]);
  });

  it("the operator form leaves them out for a new studio and keeps them when it revises an existing one", async () => {
    const { newStudioZones, wizardZones } = await import("@/app/admin/studios/wizard-zones");
    expect(newStudioZones().CA.map((z) => z.value)).not.toContain("America/Winnipeg");
    expect(wizardZones().CA.map((z) => z.value)).toContain("America/Winnipeg");
  });
});
