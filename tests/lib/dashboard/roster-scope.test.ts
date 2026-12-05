import { describe, expect, it } from "vitest";
import {
  ROSTER_SCOPE_PARAM,
  defaultRosterScope,
  filterByRosterScope,
  practitionerFilterForScope,
  resolveRosterScope,
  rosterInsightSelection,
  rosterScopeHrefs,
  rosterScopeParam,
} from "@/lib/dashboard/roster-scope";
import { dashboardDayHref } from "@/lib/dashboard/day-navigation";
import { computeTimeInsights } from "@/lib/calendar/time-insights";

// HON-48 B1: "Mine / Everyone" on the Dashboard's Today roster and the unfinished-visits list. PRESENTATION ONLY: the reads stay
// studio-scoped under RLS; "Mine" only narrows what is already readable to the viewer's own appointments. Synthetic ids only.

const ME = "p-me";
const OTHER = "p-other";

describe("the default follows the role", () => {
  it("a practitioner defaults to Mine; an owner defaults to Everyone", () => {
    expect(defaultRosterScope({ isOwner: false })).toBe("mine");
    expect(defaultRosterScope({ isOwner: true })).toBe("everyone");
  });

  it("an absent or unrecognised parameter falls back to the role default", () => {
    for (const raw of [undefined, "", "all", "MINE ", "<script>", ["bogus"]]) {
      expect(resolveRosterScope(raw, { isOwner: false }), String(raw)).toBe("mine");
      expect(resolveRosterScope(raw, { isOwner: true }), String(raw)).toBe("everyone");
    }
  });

  it("an explicit choice overrides the default either way (a repeated param reads its first value)", () => {
    expect(resolveRosterScope("everyone", { isOwner: false })).toBe("everyone");
    expect(resolveRosterScope("mine", { isOwner: true })).toBe("mine");
    expect(resolveRosterScope(["everyone", "mine"], { isOwner: false })).toBe("everyone");
  });
});

describe("filtering narrows, never widens", () => {
  const rows = [
    { id: "a1", practitioner: { id: ME } },
    { id: "a2", practitioner: { id: OTHER } },
    { id: "a3", practitioner: null },
    { id: "a4", practitioner: { id: ME } },
  ];

  it("Mine keeps only the viewer's own appointments, in order", () => {
    expect(filterByRosterScope(rows, "mine", ME).map((r) => r.id)).toEqual(["a1", "a4"]);
  });

  it("Everyone returns exactly what was read, unchanged", () => {
    expect(filterByRosterScope(rows, "everyone", ME)).toEqual(rows);
  });

  it("an appointment with no practitioner is never 'mine'", () => {
    expect(filterByRosterScope([{ id: "x", practitioner: null }], "mine", ME)).toEqual([]);
  });

  it("the unfinished-list reader gets the viewer's id for Mine and no narrowing for Everyone", () => {
    expect(practitionerFilterForScope("mine", ME)).toBe(ME);
    expect(practitionerFilterForScope("everyone", ME)).toBeNull();
  });
});

describe("Booked time follows the choice (Codex P2 on #1964)", () => {
  // A visit that began yesterday and runs past midnight is read separately (it is not in the day's roster), so it must be
  // filtered by the same choice: under Mine another practitioner's late visit must not count toward the viewer's booked time.
  const period = { startMs: Date.parse("2026-12-05T05:00:00Z"), endMs: Date.parse("2026-12-06T05:00:00Z") };
  const rows = [
    { id: "mine", status: "confirmed" as const, starts_at: "2026-12-05T15:00:00Z", ends_at: "2026-12-05T16:00:00Z", practitioner_id: ME },
    { id: "theirs-crossing", status: "confirmed" as const, starts_at: "2026-12-05T04:00:00Z", ends_at: "2026-12-05T07:00:00Z", practitioner_id: OTHER },
  ];

  it("Mine counts only the viewer's minutes, a crossing visit of another practitioner included", () => {
    expect(computeTimeInsights({ appointments: rows, period, selection: rosterInsightSelection("mine", ME) }).minutes).toBe(60);
  });

  it("Everyone counts every practitioner, the crossing part included", () => {
    expect(computeTimeInsights({ appointments: rows, period, selection: rosterInsightSelection("everyone", ME) }).minutes).toBe(180);
  });
});

describe("the URL carries a choice only when it differs from the viewer's default", () => {
  it("the parameter is `who`", () => {
    expect(ROSTER_SCOPE_PARAM).toBe("who");
  });

  it("the default is omitted so the canonical URL stays /dashboard", () => {
    expect(rosterScopeParam("mine", { isOwner: false })).toBeNull();
    expect(rosterScopeParam("everyone", { isOwner: true })).toBeNull();
    expect(rosterScopeParam("everyone", { isOwner: false })).toBe("everyone");
    expect(rosterScopeParam("mine", { isOwner: true })).toBe("mine");
  });

  it("day navigation keeps the choice alongside period and day", () => {
    expect(dashboardDayHref({ day: "2026-12-06", todayLocal: "2026-12-05", period: "month", who: "everyone" })).toBe(
      "/dashboard?period=month&day=2026-12-06&who=everyone",
    );
    expect(dashboardDayHref({ day: "2026-12-05", todayLocal: "2026-12-05", who: null })).toBe("/dashboard");
    expect(dashboardDayHref({ day: "2026-12-05", todayLocal: "2026-12-05" })).toBe("/dashboard");
  });

  it("the switch targets keep the day and period, and each lands on its own scope", () => {
    expect(rosterScopeHrefs({ day: "2026-12-06", todayLocal: "2026-12-05", period: "week", isOwner: false })).toEqual({
      mine: "/dashboard?period=week&day=2026-12-06",
      everyone: "/dashboard?period=week&day=2026-12-06&who=everyone",
    });
    expect(rosterScopeHrefs({ day: "2026-12-05", todayLocal: "2026-12-05", isOwner: true })).toEqual({
      mine: "/dashboard?who=mine",
      everyone: "/dashboard",
    });
  });
});
