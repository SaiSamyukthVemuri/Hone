import { expect, test } from "vitest";
import { formatTimelineMonths, resolveTreatmentAreas } from "@/lib/treatment-plans/display";
import { descriptionForStage, isFixedStageSet } from "@/lib/treatment-plans/stage-defaults";
import { computePlannedVsActual, estimateStageVisits } from "@/lib/treatment-time/plans";
import type { TreatmentPlanStage } from "@/lib/types/database";

const stage: TreatmentPlanStage = {
  id: "s", plan_id: "p", studio_id: "a", sort_order: 0, name: "Example", notes: null,
  created_at: "2026-01-01", updated_at: "2026-01-01", how_often_unit: "every_2_weeks",
  visit_length_minutes: 20, stage_length_unit: "weeks", stage_length_value: 5,
};
const actual = { minutes: 70, sessionCount: 4 };
const plan = { treatment_goal_minutes_override: null };

test("Prefer the ordered area list over a stale primary area and respect the display limit", () => {
  expect(resolveTreatmentAreas({ treatment_areas: ["A", "B", "C"], primary_area: "D" }, { max: 2 })).toEqual(["A", "B"]);
});

test("Recover a trimmed legacy area without creating a blank area tag", () => {
  expect(resolveTreatmentAreas({ treatment_areas: [], primary_area: " Chin " })).toEqual(["Chin"]);
  expect(resolveTreatmentAreas({ treatment_areas: [], primary_area: " " })).toEqual([]);
});

test("Represent a minimum-only timeline as a lower bound and omit an unknown timeline", () => {
  expect(formatTimelineMonths(2, null)).toBe("At least 2 months");
  expect(formatTimelineMonths(null, null)).toBeNull();
});

test("Collapse identical timeline endpoints into a single estimate while retaining true ranges", () => {
  expect(formatTimelineMonths(1, 1)).toBe("About 1 month");
  expect(formatTimelineMonths(1, 3)).toBe("1 to 3 months");
});

test("Avoid treating reordered or extended custom plans as the standard stage sequence", () => {
  const stages = ["Clearing", "Control", "Maintenance"].map(name => ({ name }));
  expect(isFixedStageSet(stages)).toBe(true);
  expect(isFixedStageSet([...stages].reverse())).toBe(false);
  expect(isFixedStageSet([...stages, { name: "Extra" }])).toBe(false);
  expect(descriptionForStage("Extra")).toBeNull();
});

test("Count the final fortnightly visit in an odd number of weeks", () => {
  expect(estimateStageVisits(stage)).toBe(3);
});

test("Sum mixed stage lengths and visit durations before calculating progress", () => {
  const second: TreatmentPlanStage = {
    ...stage, id: "b", sort_order: 1, how_often_unit: "monthly",
    stage_length_unit: "months", stage_length_value: 2, visit_length_minutes: 30,
  };
  expect(computePlannedVsActual(plan, [stage, second], actual)).toMatchObject({
    source: "stages", estimatedTotalVisits: 5, estimatedTotalMinutes: 120,
    estimatedRemainingMinutes: 50, plannedVsActualPercent: 58,
  });
});

test("Use an explicit minute goal instead of carrying over a conflicting stage visit count", () => {
  expect(computePlannedVsActual({ treatment_goal_minutes_override: 100 }, [stage], actual)).toMatchObject({
    source: "override", estimatedTotalMinutes: 100, estimatedTotalVisits: null,
    estimatedRemainingMinutes: 30, plannedVsActualPercent: 70,
  });
});

test("Cap displayed progress at 100 percent without discarding excess logged minutes", () => {
  expect(computePlannedVsActual(plan, [stage], actual)).toMatchObject({
    actualLoggedMinutes: 70, estimatedRemainingMinutes: 0, plannedVsActualPercent: 100,
  });
});

test("Keep actual session totals when there is no estimate and leave progress unknown", () => {
  expect(computePlannedVsActual(plan, [], actual)).toMatchObject({
    source: "none", estimatedTotalVisits: null, estimatedTotalMinutes: null,
    actualSessionCount: 4, actualLoggedMinutes: 70, estimatedRemainingMinutes: null, plannedVsActualPercent: null,
  });
});
