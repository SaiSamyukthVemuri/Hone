import { describe, expect, it } from "vitest";

import { forecastSnapshot, scoreForecasts } from "@/lib/business-analytics/review/forecast";

const scope = { studioId: "studio-a", currency: "cad" as const };
const issuedOn = "2026-02-06";
const context = { ...scope, today: "2026-05-08" };
const scenario = (days: 30 | 90) => ({
  days,
  booked: { minutes: 30, cents: 5000 },
  minutes: { low: 30, typical: 40, high: 50 },
  value: { low: 4000, typical: 5000, high: 6000 },
});
const input = () => ({
  ...scope, issuedOn,
  prices: new Map([["short", 2000], ["long", 4000]]),
  scenarios: [scenario(30), scenario(90)],
});
const saved = () => JSON.parse(JSON.stringify(forecastSnapshot(input())));
const visit = (date: string, status = "completed") => ({ date, status, serviceId: "short", minutes: 25 });

describe("service forecast history", () => {
  it("freezes planner output and catalog prices without copying other fields", () => {
    const original = input();
    const snap = forecastSnapshot({ ...original, scenarios: original.scenarios.map(s => ({ ...s, privateData: "omit" })) });
    original.prices.set("short", 9000);
    original.scenarios[0].value.high = 0;
    expect(JSON.stringify(snap)).not.toMatch(/privateData|booked/);
    const scores = scoreForecasts(snap, { ...context, today: "2026-05-07" }, [visit("2026-02-07")]);
    expect(scores?.[0].value).toEqual({ low: 4000, typical: 5000, high: 6000, actual: 2000, delta: -3000, errorPercent: 150, inRange: false });
    expect(scores?.[1].state).toBe("pending");
  });

  it("includes days 1 through N, handles local DST edges, and waits for the closing day to end", () => {
    const visits = [
      visit(issuedOn), visit("2026-02-07"), visit("2026-03-08"), visit("2026-03-09"),
      visit("2026-03-10", "cancelled"), visit("2026-03-11", "no_show"),
      visit("2026-05-07"), visit("2026-05-08"),
    ];
    expect(scoreForecasts(saved(), { ...context, today: "2026-03-08" }, visits)?.[0]).toMatchObject({
      state: "pending", through: "2026-03-08", value: null, minutes: null,
    });
    const scores = scoreForecasts(saved(), context, visits);
    expect(scores?.[0]).toMatchObject({
      state: "closed", value: { actual: 4000, delta: -1000, inRange: true, errorPercent: 25 },
      minutes: { actual: 50, delta: 10, inRange: true, errorPercent: 20 },
    });
    expect(scores?.[1]).toMatchObject({ state: "closed", through: "2026-05-07", value: { actual: 8000, inRange: false } });
  });

  it("distinguishes known zero, missing prices or durations, and unresolved outcomes", () => {
    expect(scoreForecasts(saved(), context, [])?.[0].value).toMatchObject({ actual: 0, delta: -5000, errorPercent: null });
    const visits = [{ ...visit("2026-02-10"), serviceId: "new-service" }, visit("2026-04-15", "confirmed")];
    const scores = scoreForecasts(saved(), context, visits);
    expect(scores?.[0]).toMatchObject({ state: "closed", value: null, minutes: { actual: 25 } });
    expect(scores?.[1]).toMatchObject({ state: "unresolved", value: null, minutes: null });
    expect(scoreForecasts(saved(), context, [{ ...visit("2026-02-12"), minutes: null }])?.[0])
      .toMatchObject({ minutes: null, value: { actual: 2000 } });
    const unpriced = input().scenarios.map(s => ({ ...s, value: null }));
    expect(scoreForecasts(forecastSnapshot({ ...input(), scenarios: unpriced }), context, [])?.[0].value).toBeNull();
    expect(forecastSnapshot({ ...input(), scenarios: unpriced.map(s => ({ ...s, minutes: null })) })).toBeNull();
  });

  it("does not turn unreadable history or unsafe money sums into evidence", () => {
    const day = visit("2026-02-28");
    expect(scoreForecasts(saved(), context, [visit("2026-02-29")])).toBeNull();
    const high = { ...saved(), prices: [["short", Number.MAX_SAFE_INTEGER]] };
    expect(scoreForecasts(high, context, [day, visit("2026-02-15")])?.[0])
      .toMatchObject({ value: null, minutes: { actual: 50 } });
    const missing = { ...saved(), prices: [["short", null]] };
    expect(scoreForecasts(missing, context, [day])?.[0].value).toBeNull();
    const free = { ...saved(), prices: [["short", 0]] };
    expect(scoreForecasts(free, context, [day])?.[0].value).toMatchObject({ actual: 0, errorPercent: null });
  });

  it("allows several months but rejects duplicate dates and malformed or mixed batches as a whole", () => {
    const older = { ...saved(), issuedOn: "2026-01-05" };
    expect(scoreForecasts([older, saved()], context, [])?.map(s => s.issuedOn)).toEqual([issuedOn, issuedOn, older.issuedOn, older.issuedOn]);
    expect(scoreForecasts([older, older], context, [])).toBeNull();
    for (const bad of [
      { studioId: "studio-b" }, { currency: "usd" }, { issuedOn: "2026-02-29" }, { issuedOn: "2026-05-09" },
      { version: 2 }, { notes: "unexpected" }, { prices: [["id", 12], ["id", 24]] },
      { prices: [["id", -1]] }, { prices: [["id", Number.MAX_SAFE_INTEGER + 1]] },
      { scenarios: [saved().scenarios[0], saved().scenarios[0]] },
      { scenarios: [saved().scenarios[0], { ...saved().scenarios[1], value: { low: 20, typical: 10, high: 30 } }] },
    ]) expect(scoreForecasts([older, { ...saved(), ...bad }], context, [])).toBeNull();
    for (const invalid of [null, "", {}, [null], [], Array(37).fill(older)]) expect(scoreForecasts(invalid, context, [])).toBeNull();
  });
});
