import { describe, expect, it } from "vitest";
import { serviceScenarios, type ScenarioVisit } from "@/lib/business-analytics/service-scenarios";

function visit(day: number, other: Partial<ScenarioVisit> = {}): ScenarioVisit {
  return { day, status: day < 0 ? "completed" : "confirmed", minutes: 60, price: 10000, ...other };
}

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
