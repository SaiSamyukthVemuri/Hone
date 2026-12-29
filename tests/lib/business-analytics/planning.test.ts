import { describe, expect, it } from "vitest";
import { intakeEvidence, intakePlan, type PlanningVisit } from "@/lib/business-analytics/intake-plan";
import { serviceScenarios } from "@/lib/business-analytics/service-scenarios";

function visit(day: number, other: Partial<PlanningVisit> = {}): PlanningVisit {
  return { day, start: day * 86400000, status: day < 0 ? "completed" : "confirmed",
    minutes: 60, price: 10000, consultation: false, client: "returning", service: "hour", ...other };
}
const consult = { service: "intro", consultation: true };
const cohort = Array.from({ length: 10 }, (_, i) => {
  const client = String(i);
  return [visit(-140, { ...consult, client }), ...(i < 5 ? [
    visit(-135, { client }), visit(-112, { client, minutes: 30 }), visit(-111, { client }),
  ] : [])];
}).flat();
const fit = { fit: 6, outstanding: 2, open: 4 };

describe("28-day studio plan", () => {
  it("uses completed first consultations with a full follow-up period and the selected service", () => {
    const other = [
      visit(-28, { ...consult, client: "too soon" }), visit(-27, { client: "too soon" }),
      visit(-124, { ...consult, client: "0" }), visit(-160), visit(-116, consult),
      visit(-150, { ...consult, client: "other", service: "free" }),
      visit(-135, { client: "6", status: "cancelled" }),
    ];
    const data = intakeEvidence([...cohort, ...other].reverse(), "intro");
    expect(data).toMatchObject({ consultations: 10, converted: 5, repeated: 5, minutesPerStart: 90 });
    expect(intakeEvidence(cohort, "free").minutesPerStart).toBeNull();
    expect(intakeEvidence(cohort.slice(1), "intro").minutesPerStart).toBeNull();
  });
  it("reserves the larger of booked and recent demand once per client, plus consultations and open offers", () => {
    const data = intakeEvidence([...cohort, visit(-7), visit(-14), visit(0), visit(27),
      visit(28), visit(1, { ...consult, client: "next" }), visit(2, { client: "next" }),
      visit(-34, { client: "recent" }), visit(7, { status: "cancelled" })], "intro");
    expect(data.bookedMinutes).toBe(180);
    expect(data.protectedMinutes).toBe(120 + 90 + 30);
    expect(intakePlan(data, fit, 10, 12, 100)).toEqual({
      reserved: 420, budget: 720, starts: 3, consults: 6, offers: 3, shortfall: 0, prospects: null,
    });
    expect(intakePlan(data, fit, 10, 6, 90)).toMatchObject({ shortfall: 96, offers: 0 });
    expect(intakePlan(data, fit, 10, 40, 90)?.offers).toBe(4);
    expect(intakePlan(data, fit, 1, 40, 90)?.offers).toBe(1);
  });
  it("separates a longer-term waitlist target from this round and withholds ambiguous invitation outcomes", () => {
    const counts = { invitationsTotal: 20, peopleInvited: 20, bookedLinkedLive: 5, bookedThenCancelled: 2, convertedUnlinked: 0 };
    const data = intakeEvidence(cohort, "intro", counts);
    expect(intakePlan(data, fit, 2, 12, 100)).toMatchObject({ starts: 6, consults: 12, prospects: 48, offers: 2 });
    for (const patch of [{ peopleInvited: 19 }, { convertedUnlinked: 1 }, { bookedThenCancelled: 16 }, { bookedLinkedLive: 4 }]) {
      expect(intakeEvidence(cohort, "intro", { ...counts, ...patch }).linkedRate).toBeNull();
    }
  });
  it("never turns missing history, invalid controls or unverified availability into a recommendation", () => {
    const data = intakeEvidence(cohort, "intro");
    expect(intakePlan(data, null, 2, 100, 90)).toBeNull();
    expect(intakePlan(data, fit, null, 100, 90)).toBeNull();
    expect(intakePlan(data, fit, 2, NaN, 90)).toBeNull();
    expect(intakePlan(data, fit, 2, 0.01, 90)).toBeNull();
    expect(intakePlan(data, fit, 2, 100, 101)).toBeNull();
    expect(intakePlan(intakeEvidence([], null), fit, 2, 100, 90)).toBeNull();
  });
});

describe("service scenarios", () => {
  const history = Array.from({ length: 84 }, (_, i) => visit(i - 84));
  it("replays a steady synthetic studio against held-out actuals without counting confirmed bookings twice", () => {
    const actual = Array.from({ length: 90 }, (_, i) => visit(i + 1, { status: "completed" }));
    const forecasts = serviceScenarios([...history, visit(0), visit(1), visit(30), visit(31), visit(90), visit(91)]);
    for (const forecast of forecasts) {
      const expected = actual.slice(0, forecast.days).reduce((sum, v) => sum + v.price!, 0);
      expect(forecast.value).toEqual({ low: expected, typical: expected, high: expected });
      expect(forecast.minutes?.typical).toBe(60 * forecast.days);
      expect(forecast.booked.cents).toBe(forecast.days === 30 ? 20000 : 40000);
    }
  });
  it("reduces unusually heavy confirmed volume for lost time and excludes cancelled future visits", () => {
    const lost = history.map((v, i) => visit(v.day, { status: i % 2 ? "cancelled" : "no_show" }));
    const [result] = serviceScenarios([...history, ...lost, visit(1, { minutes: 240, price: 40000 }),
      visit(2, { status: "cancelled" })]);
    expect(result.booked).toEqual({ minutes: 240, cents: 40000 });
    expect(result.value?.typical).toBe(310000);
  });
  it("keeps an empty historical week from cancelling future bookings", () => {
    const sparse = history.slice(0, 56);
    const confirmed = Array.from({ length: 30 }, (_, i) => visit(i + 1));
    const [result] = serviceScenarios([...sparse, ...confirmed]);
    expect(result.value).toEqual({ low: 300000, typical: 300000, high: 300000 });
  });
  it("shows the booked total independently and withholds unsupported projections", () => {
    expect(serviceScenarios([visit(5)])[0]).toMatchObject({ booked: { cents: 10000 }, value: null, minutes: null });
    expect(serviceScenarios([...history, visit(-5, { price: null })])[0].value).toBeNull();
    const result = serviceScenarios([...history, visit(31, { price: null })]);
    expect(result[0].value?.typical).toBe(300000);
    expect(result[1]).toMatchObject({ booked: { cents: null }, value: null, minutes: { typical: 5400 } });
  });
  it("repeats seeded trials and preserves increasing percentiles on variable weeks", () => {
    const varied = history.filter(v => v.day < -21);
    const runs = serviceScenarios(varied);
    expect(runs).toEqual(serviceScenarios(varied));
    for (const { value } of runs) {
      expect(value!.low).toBeLessThan(value!.typical);
      expect(value!.typical).toBeLessThan(value!.high);
    }
  });
});
