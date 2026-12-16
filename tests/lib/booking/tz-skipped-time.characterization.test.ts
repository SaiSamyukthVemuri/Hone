import { describe, expect, it } from "vitest";
import { localDateString, utcInstantFromLocal } from "@/lib/booking/tz";

// Current behaviour of utcInstantFromLocal for wall-clock times the clocks skip, pinned while the
// skipped-hour policy is under review. These are not endorsements: when the policy changes, update the
// expected values in the same change. tz-dst-two-pass.test.ts documents the intended convention for
// Toronto ("one hour before the wall-clock string"); the other zones show where that convention does not
// hold today. Postgres resolves the same times forward (tests/db/tz-skipped-time-parity.db.test.ts).

const iso = (day: string, time: string, tz: string) => utcInstantFromLocal(day, time, tz).toISOString();

describe("skipped wall-clock times: current behaviour", () => {
  it("Toronto 02:30 on 8 Mar 2026 maps one hour before, to 01:30 EST (the documented convention)", () => {
    expect(iso("2026-03-08", "02:30", "America/Toronto")).toBe("2026-03-08T06:30:00.000Z");
  });

  it("Toronto and Vancouver behave the same way on the 2027 spring-forward day", () => {
    expect(iso("2027-03-14", "02:30", "America/Toronto")).toBe("2027-03-14T06:30:00.000Z");
    expect(iso("2027-03-14", "02:30", "America/Vancouver")).toBe("2027-03-14T09:30:00.000Z");
  });

  it("London, east of UTC, maps 01:30 on 28 Mar 2027 one hour after, to 02:30 BST", () => {
    expect(iso("2027-03-28", "01:30", "Europe/London")).toBe("2027-03-28T01:30:00.000Z");
  });

  it("Santiago skips midnight on 6 Sep 2026: the start of that day lands at 23:00 on 5 Sep", () => {
    expect(iso("2026-09-06", "00:00", "America/Santiago")).toBe("2026-09-06T03:00:00.000Z");
    expect(localDateString(new Date("2026-09-06T03:00:00.000Z"), "America/Santiago")).toBe("2026-09-05");
  });

  it("zones without daylight saving time are unaffected", () => {
    expect(iso("2027-03-14", "02:30", "America/Regina")).toBe("2027-03-14T08:30:00.000Z");
    expect(iso("2027-03-14", "02:30", "America/Phoenix")).toBe("2027-03-14T09:30:00.000Z");
  });
});
