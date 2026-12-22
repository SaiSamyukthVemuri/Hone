import { describe, expect, it } from "vitest";
import {
  buildCancellationOpening,
  startsUsingFreedTime,
  type ConsultationInOpening,
  type FreedTime,
  type WaitlistPerson,
} from "@/lib/waitlist/cancellation-opening";
import { openingInviteDraft } from "@/lib/waitlist/cancellation-opening-draft";
import { buildDaySlots, type ReservationRow } from "@/lib/booking/slots";

const TZ = "America/Toronto";
const FREED: FreedTime = { appointmentId: "a1", practitionerId: "p1", practitionerName: "Ada Example", startsAt: "2027-01-05T19:00:00.000Z", endsAt: "2027-01-05T20:30:00.000Z" };
const at = (hhmm: string, minutes = 30) => {
  const start = Date.parse(`2027-01-05T${hhmm}:00.000Z`);
  return { start: new Date(start).toISOString(), end: new Date(start + minutes * 60_000).toISOString() };
};
const consult = (extra: Partial<ConsultationInOpening> = {}): ConsultationInOpening => ({ id: "s1", name: "Consultation", modality: "consultation", minutes: 30, starts: [at("19:00")], ...extra });
const person = (entryId: string, extra: Partial<WaitlistPerson> = {}): WaitlistPerson => ({
  entryId, name: `Person ${entryId}`, joinedAt: "2026-12-01T12:00:00.000Z", status: "waiting", dayPreference: null, needsReview: false, ...extra,
});
const build = (people: WaitlistPerson[], extra: Partial<Parameters<typeof buildCancellationOpening>[0]> = {}) =>
  buildCancellationOpening({ freed: FREED, timeZone: TZ, services: [consult()], beyondRange: false, timeIsOpen: false, people, ...extra });
const ids = (list: ReadonlyArray<{ entryId: string }>) => list.map((p) => p.entryId);

describe("who fits a cancelled time", () => {
  it("lists the longest wait first and puts an unknown join date last", () => {
    const o = build([person("late", { joinedAt: "2026-12-20T12:00:00.000Z" }), person("unknown", { joinedAt: null }), person("early", { joinedAt: "2026-11-01T12:00:00.000Z" })]);
    expect(ids(o.fits)).toEqual(["early", "late", "unknown"]);
    expect(o).toMatchObject({ waiting: 3, minutes: 90, date: "2027-01-05", noTime: null });
  });
  it("gives each other person one reason, and the numbers add up", () => {
    const o = build([
      person("ok", { dayPreference: "weekdays" }),
      person("weekend", { dayPreference: "weekends" }),
      person("review", { needsReview: true, dayPreference: "weekends" }),
      person("claimed", { status: "claimed" }),
      person("invited", { status: "invited" }),
    ]);
    expect(ids(o.fits).sort()).toEqual(["claimed", "ok"]);
    expect(o.notFit.map((r) => [r.reason, ids(r.people)])).toEqual([["day_not_preferred", ["weekend"]], ["needs_review", ["review"]]]);
    expect(ids(o.invited)).toEqual(["invited"]);
    expect(o.waiting).toBe(o.fits.length + o.notFit.reduce((n, r) => n + r.people.length, 0));
  });
  it("someone who already holds an invitation is never offered again", () => {
    const o = build([person("invited", { status: "invited" })]);
    expect(o.fits).toEqual([]);
    expect(o.waiting).toBe(0);
  });
  it("keeps an invitation that ran out, or was used without a booking, apart from a live one", () => {
    const o = build([person("live", { status: "invited" }), person("over", { status: "invitation_ran_out" }), person("used", { status: "invitation_used" })]);
    expect([ids(o.invited), ids(o.ranOut), ids(o.used)]).toEqual([["live"], ["over"], ["used"]]);
    expect(o.fits).toEqual([]);
    expect(o.waiting).toBe(0);
  });
  it("reads the weekday in the studio's own time zone", () => {
    const sundayNight: FreedTime = { ...FREED, startsAt: "2027-01-11T02:00:00.000Z", endsAt: "2027-01-11T03:00:00.000Z" };
    const starts = [{ start: "2027-01-11T02:00:00.000Z", end: "2027-01-11T02:30:00.000Z" }];
    const o = build([person("wd", { dayPreference: "weekdays" }), person("we", { dayPreference: "weekends" })], { freed: sundayNight, services: [consult({ starts })] });
    expect(ids(o.fits)).toEqual(["we"]);
    expect(o.date).toBe("2027-01-10");
  });
  it("uses the first consultation the booking engine offers", () => {
    const o = build([person("a")], { services: [consult({ id: "long", minutes: 120, starts: [] }), consult({ id: "short" })] });
    expect(o.service?.id).toBe("short");
    expect(o.services).toHaveLength(2);
  });
});

describe("when no consultation can start", () => {
  it.each([
    ["no_service", { services: [] }],
    ["beyond_range", { services: [consult({ starts: [] })], beyondRange: true }],
    ["too_short", { services: [consult({ starts: [], minutes: 120 })] }],
    ["taken_or_closed", { services: [consult({ starts: [] })] }],
    ["not_offered", { services: [consult({ starts: [] })], timeIsOpen: true }],
  ] as const)("says %s and offers nobody", (reason, extra) => {
    const o = build([person("a"), person("b", { needsReview: true })], extra as never);
    expect(o.noTime).toBe(reason);
    expect(o.fits).toEqual([]);
    expect(o.notFit).toEqual([{ reason: "no_time", people: [{ entryId: "a", name: "Person a" }, { entryId: "b", name: "Person b" }] }]);
    expect(openingInviteDraft(o, TZ, new Date("2027-01-01T12:00:00Z"))).toBeNull();
  });
});

describe("starts that use the freed time", () => {
  it("keeps a start that uses some of the freed time and drops one that only touches it", () => {
    const slots = [at("18:30"), at("18:45"), at("19:00"), at("20:15"), at("20:30")];
    expect(startsUsingFreedTime(FREED, slots).map((s) => s.start.slice(11, 16))).toEqual(["18:45", "19:00", "20:15"]);
  });
  const freed = { startsAt: "2027-01-05T19:30:00.000Z", endsAt: "2027-01-05T20:30:00.000Z" };
  const offered = (duration: number, buffer: number, reservations: ReservationRow[], time = freed) =>
    startsUsingFreedTime(time, buildDaySlots({ dateStr: "2027-01-05", tz: TZ, duration, buffer, openTime: "09:00", closeTime: "17:00", reservations })).map((s) => s.start.slice(11, 16));
  it("with the real booking engine, keeps the times the cancellation opened even when they start before it", () => {
    expect(offered(60, 0, [])).toEqual(["19:00", "20:00"]);
    const next = { starts_at: "2027-01-05T20:30:00.000Z", ends_at: "2027-01-05T22:00:00.000Z", source_kind: "appointment", source_id: "x" } as ReservationRow;
    expect(offered(60, 15, [next])).toEqual(["19:00", "19:15"]);
  });
  it("with the real booking engine, a short time between its start times is not offered at all", () => {
    expect(offered(30, 0, [], { startsAt: "2027-01-05T19:30:00.000Z", endsAt: "2027-01-05T20:00:00.000Z" })).toEqual([]);
  });
});

describe("the invitation is filled in for this time", () => {
  const o = build([person("a")]);
  it("reaches exactly the freed day and allows only its weekday", () => {
    expect(openingInviteDraft(o, TZ, new Date("2027-01-01T12:00:00Z"))).toEqual({ serviceId: "s1", windowDays: 5, allowedWeekdays: [2] });
  });
  it("counts today in the studio's time zone", () => {
    expect(openingInviteDraft(o, TZ, new Date("2027-01-05T03:00:00Z"))?.windowDays).toBe(2);
    expect(openingInviteDraft(o, TZ, new Date("2027-01-05T12:00:00Z"))?.windowDays).toBe(1);
  });
  it("offers nothing for a day already gone or too far away", () => {
    expect(openingInviteDraft(o, TZ, new Date("2027-01-07T12:00:00Z"))).toBeNull();
    expect(openingInviteDraft(o, TZ, new Date("2025-06-01T12:00:00Z"))).toBeNull();
  });
});
