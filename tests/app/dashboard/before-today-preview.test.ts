import { describe, expect, it } from "vitest";
import { compactBeforeToday } from "@/lib/dashboard/before-today-previews";
import type { BeforeToday } from "@/lib/sessions/before-today";
function briefing(over: Partial<BeforeToday> = {}): BeforeToday {
  return {
    unavailable: false,
    hasHistory: true,
    lastTreated: {
      startedAt: "2026-06-11T00:54:00Z",
      modality: "electrolysis",
      areasLine: "Upper lip and Chin",
      minutes: 30,
      probeLot: "460941",
    },
    remember: {
      watchLines: ["start lower next time"],
      plan: "Start lower on upper lip.",
      hasNotes: true,
    },
    response: {
      toleranceRating: 3,
      reactionLabel: "Mild redness",
      reactionNotes: null,
      hasAny: true,
    },
    setup: {
      frequency: "27.12 MHz",
      probe: "Ballet F3",
      modeLabel: "Thermolysis",
      energyLevel: null,
      areaName: "Chin",
    },
    latestSetupLine: "27.12 MHz · Ballet F3 · Thermolysis",
    reminders: [],
    ...over,
  };
}
describe("compactBeforeToday", () => {
  it("no charted history collapses to the compact empty state", () => {
    const p = compactBeforeToday(
      briefing({ hasHistory: false, lastTreated: null }),
    );
    expect(p.hasHistory).toBe(false);
    expect(p.rememberLine).toBeNull();
  });
  it("Watch wins over Plan for the single Remember line", () => {
    expect(compactBeforeToday(briefing()).rememberLine).toBe(
      "start lower next time",
    );
    const planOnly = compactBeforeToday(
      briefing({
        remember: {
          watchLines: [],
          plan: "Start lower on upper lip.",
          hasNotes: true,
        },
      }),
    );
    expect(planOnly.rememberLine).toBe("Start lower on upper lip.");
    const none = compactBeforeToday(
      briefing({
        remember: {
          watchLines: [],
          plan: null,
          hasNotes: false,
        },
      }),
    );
    expect(none.rememberLine).toBeNull();
  });
  it("records line summarizes (count, not checklist) and agrees with the full card", () => {
    expect(compactBeforeToday(briefing()).recordsLine).toBe(
      "Records look complete.",
    );
    expect(
      compactBeforeToday(briefing({ reminders: ["a"] })).recordsLine,
    ).toBe("Records: 1 reminder");
    expect(
      compactBeforeToday(briefing({ reminders: ["a", "b"] })).recordsLine,
    ).toBe("Records: 2 reminders");
  });
  it("setup line passes through; null means Not recorded at render time", () => {
    expect(compactBeforeToday(briefing()).setupLine).toBe(
      "27.12 MHz · Ballet F3 · Thermolysis",
    );
    expect(
      compactBeforeToday(briefing({ latestSetupLine: null })).setupLine,
    ).toBeNull();
  });
});
