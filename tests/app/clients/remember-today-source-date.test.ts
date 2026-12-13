import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { RememberToday } from "@/components/before-today-card";
import { buildBeforeToday } from "@/lib/sessions/before-today";

const TZ = "America/Toronto";
const LATEST = "2026-03-10T15:00:00Z";
const OLDER_WITH_NOTES = "2026-02-03T15:00:00Z";
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const base = {
  lastTreatment: {
    startedAt: LATEST, modality: "electrolysis", areaNames: ["Chin"], aftercareExplainedAt: null,
    blockLots: ["L1"], blockMinutes: [15], blockReactionNotes: [null],
  },
  intelligence: { latestReactionLabel: null, latestToleranceRating: null, areas: [] },
  client: { dateOfBirth: null, phone: null, address: null },
};

describe("Remember for today dates its notes by the session they came from (Codex P2 on #2242)", () => {
  it("two sessions where only the older one has notes: the footer names the older session's date, never the latest", () => {
    const briefing = buildBeforeToday({
      ...base,
      watchPlan: { watchLines: ["Chin: start lower"], nextSessionNote: null },
      watchPlanStartedAt: OLDER_WITH_NOTES,
    });
    const out = text(createElement(RememberToday, { briefing, timeZone: TZ }));
    expect(out).toContain("Chin: start lower");
    expect(out).toContain("From the previous treatment · Feb 3, 2026");
    expect(out).not.toContain("Mar 10, 2026");
  });

  it("no notes anywhere: no source line at all, so nothing is dated", () => {
    const briefing = buildBeforeToday({ ...base, watchPlan: null, watchPlanStartedAt: null });
    expect(renderToStaticMarkup(createElement(RememberToday, { briefing, timeZone: TZ }))).not.toContain("remember-today-source");
  });

  it("the profile passes the watch/plan source session's start time, not the last treatment's", () => {
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(page).toMatch(/preClientWatchPlanAt = watchPlanSource\.started_at;/);
    expect(page).toMatch(/watchPlanStartedAt: preClientWatchPlanAt,/);
  });
});
