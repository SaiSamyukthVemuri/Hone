import { describe, expect, it } from "vitest";
import { choicesQuery, dateBounds, readChoices } from "@/lib/message-preview/choices";

const NOW = Date.parse("2026-10-07T15:00:00.000Z");
const TZ = "America/Toronto";
const read = (raw: Record<string, string | string[] | undefined>, ids = ["a", "b"]) => readChoices(raw, ids, NOW, TZ);

describe("the choices in the address bar", () => {
  it("starts with a weekday a week away, booked by the studio", () => {
    expect(read({})).toEqual({ serviceId: "a", path: "studio_booked", date: "2026-10-14", time: "10:00", intake: "none", agreedToTexts: true });
    expect(readChoices({}, ["a"], Date.parse("2026-10-10T15:00:00.000Z"), TZ)!.date).toBe("2026-10-19");
  });

  it("is null when the studio has no services", () => {
    expect(read({}, [])).toBeNull();
  });

  it("uses only a service from this studio, whatever the address says", () => {
    expect(read({ service: "b" })!.serviceId).toBe("b");
    expect(read({ service: "another-studios-service" })!.serviceId).toBe("a");
    expect(read({ service: ["b", "b"] })!.serviceId).toBe("a");
  });

  it.each(["2026-02-30", "2026-10-06", "2027-10-09", "tomorrow", "2026-10-14T00:00", ""])("ignores the date %j", (date) => {
    expect(read({ date })!.date).toBe("2026-10-14");
  });

  it.each(["24:00", "9:00", "10:60", "now"])("ignores the time %j", (time) => {
    expect(read({ time })!.time).toBe("10:00");
  });

  it("the first day is today in the studio's own time zone", () => {
    expect(dateBounds(Date.parse("2026-10-08T03:00:00.000Z"), TZ).min).toBe("2026-10-07");
  });

  it("comes back the same after a round trip, and leaves out the form choice where it does not apply", () => {
    const c = read({ service: "b", how: "portal_return", date: "2026-11-03", time: "17:45", intake: "finished", texts: "no" })!;
    expect(read(Object.fromEntries(new URLSearchParams(choicesQuery(c))))).toEqual(c);
    expect(choicesQuery({ ...c, path: "online_new" })).not.toContain("intake=");
  });
});
