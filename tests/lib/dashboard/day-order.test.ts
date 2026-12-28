import { describe, expect, it } from "vitest";
import { dayOrder, type VisitTime } from "@/lib/dashboard/day-order";
import { localTimeString12h, utcInstantFromLocal } from "@/lib/booking/tz";

const at = (time: string) => `2026-11-04T${time}:00Z`;
const visit = (id: string, start: string, end: string, practitioner = "Robin Example"): VisitTime => ({ id, startsAt: at(start), endsAt: at(end), practitioner });
const everyOrderOf = <T,>(list: readonly T[]): T[][] => (list.length < 2 ? [[...list]] : list.flatMap((one, i) => everyOrderOf([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [one, ...rest])));

describe("the order of a day", () => {
  it("is the start time, from the morning to the late evening", () => {
    const day = [visit("late", "22:35", "23:20"), visit("nine", "09:00", "10:00"), visit("noon", "12:00", "13:00"), visit("eight", "08:00", "08:30"), visit("evening", "18:15", "19:00")];
    expect(dayOrder(day)).toEqual(["eight", "nine", "noon", "evening", "late"]);
  });
  it("at the same start the shorter visit stands first, then the practitioner's name, then the id, however the visits arrive", () => {
    const day = [visit("long", "09:00", "10:30"), visit("sky", "09:00", "09:45", "Sky Example"), visit("b", "09:00", "09:45"), visit("a", "09:00", "09:45"), visit("before", "08:30", "11:00", "Sky Example")];
    for (const arrival of everyOrderOf(day)) expect(dayOrder(arrival)).toEqual(["before", "a", "b", "sky", "long"]);
  });
  it("compares moments, not how they are written", () => {
    expect(dayOrder([{ ...visit("b", "09:00", "10:00"), startsAt: "2026-11-04T05:00:00-05:00" }, visit("a", "09:30", "10:00")])).toEqual(["a", "b"]);
  });
  it("follows the clock of the studio also on the nights that the clocks change", () => {
    for (const [day, times] of [["2026-11-01", ["00:15", "03:30", "09:00", "21:00"]], ["2026-03-08", ["01:30", "03:15", "09:00", "21:00"]]] as const) {
      const visits = times.map((time) => {
        const start = utcInstantFromLocal(day, time, "America/Toronto");
        return { id: localTimeString12h(start, "America/Toronto"), startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 1_800_000).toISOString(), practitioner: "" };
      });
      expect(dayOrder([...visits].reverse()), day).toEqual(visits.map((v) => v.id));
    }
  });
  it("leaves the given list alone", () => {
    const day = Object.freeze([visit("b", "10:00", "11:00"), visit("a", "09:00", "10:00")]);
    expect(dayOrder(day)).toEqual(["a", "b"]);
    expect(day.map((v) => v.id)).toEqual(["b", "a"]);
  });
});
