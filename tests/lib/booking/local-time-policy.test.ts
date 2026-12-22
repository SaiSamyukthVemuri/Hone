import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { appointmentStartFromLocal, blockRangeFromLocal } from "@/lib/booking/local-time-policy";

const TZ = "America/Toronto";

describe("appointmentStartFromLocal", () => {
  it("accepts an ordinary time", () => {
    expect(appointmentStartFromLocal("2027-06-15", "09:30", TZ, "12h")).toEqual({ ok: true, instant: new Date("2027-06-15T13:30:00.000Z") });
  });

  it("refuses a time the clocks skip and offers the same time either side of the change", () => {
    const r = appointmentStartFromLocal("2027-03-14", "02:30", TZ, "12h");
    expect(r).toEqual({
      ok: false,
      reason: "skipped",
      error: "2:30 AM doesn't exist on Mar 14, 2027: the clocks go forward. Choose 1:30 AM or 3:30 AM.",
      options: [
        { instant: "2027-03-14T06:30:00.000Z", label: "1:30 AM" },
        { instant: "2027-03-14T07:30:00.000Z", label: "3:30 AM" },
      ],
    });
  });

  it("refuses a skipped time even when a chosen instant is supplied", () => {
    expect(appointmentStartFromLocal("2027-03-14", "02:30", TZ, "24h", "2027-03-14T07:30:00.000Z").ok).toBe(false);
  });

  it("refuses a repeated time until one of its two instants is chosen, then keeps that instant", () => {
    const r = appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h");
    expect(r).toMatchObject({ ok: false, reason: "ambiguous" });
    if (r.ok) return;
    expect(r.error).toBe("1:30 AM happens twice on Nov 7, 2027: the clocks go back. Choose 1:30 AM EDT (first) or 1:30 AM EST (second).");
    expect(r.options.map((o) => o.instant)).toEqual(["2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z"]);
    expect(appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h", "2027-11-07T06:30:00.000Z")).toEqual({ ok: true, instant: new Date("2027-11-07T06:30:00.000Z") });
    expect(appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h", "2027-11-07T05:30:00.000Z")).toEqual({ ok: true, instant: new Date("2027-11-07T05:30:00.000Z") });
    expect(appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h", "2027-11-07T07:30:00.000Z").ok).toBe(false);
  });
});

describe("blockRangeFromLocal", () => {
  it("refuses a block that starts or ends at a time the clocks skip", () => {
    expect(blockRangeFromLocal("2027-03-14", "02:15", "04:00", TZ, "12h")).toEqual({
      ok: false,
      error: "2:15 AM doesn't exist on Mar 14, 2027: the clocks go forward. Choose 1:15 AM or 3:15 AM.",
    });
    expect(blockRangeFromLocal("2027-03-14", "01:00", "02:30", TZ, "24h").ok).toBe(false);
  });

  it("covers the whole repeated hour: the start takes the first occurrence, the end the second", () => {
    expect(blockRangeFromLocal("2027-11-07", "01:00", "01:30", TZ, "12h")).toEqual({
      ok: true,
      startsAt: new Date("2027-11-07T05:00:00.000Z"),
      endsAt: new Date("2027-11-07T06:30:00.000Z"),
    });
  });

  it("leaves an ordinary block unchanged", () => {
    expect(blockRangeFromLocal("2027-06-15", "12:00", "13:00", TZ, "12h")).toEqual({
      ok: true,
      startsAt: new Date("2027-06-15T16:00:00.000Z"),
      endsAt: new Date("2027-06-15T17:00:00.000Z"),
    });
  });
});

describe("every entry point that takes a typed local time uses the policy", () => {
  it.each([
    ["app/(app)/calendar/calendar-block-actions.ts", "blockRangeFromLocal("],
    ["app/(app)/settings/availability/actions.ts", "blockRangeFromLocal("],
    ["app/(app)/calendar/move-appointment-actions.ts", "appointmentStartFromLocal("],
    ["app/(app)/calendar/MoveAppointmentDialog.tsx", "appointmentStartFromLocal("],
    ["app/(app)/calendar/QuickBookDrawer.tsx", "appointmentStartFromLocal("],
    ["app/(app)/clients/[id]/BookAppointment.tsx", "appointmentStartFromLocal("],
  ])("%s", (file, call) => {
    const src = readFileSync(file, "utf8");
    expect(src).toContain(call);
    expect(src).not.toMatch(/utcInstantFromLocal\([^)]*(?:Local|Time|localTime|customTime)[^)]*\)/);
  });
});
