import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { VisitSummary } from "@/app/(app)/clients/[id]/_profile/VisitSummary";
import { LastVisitCard } from "@/components/last-visit-card";
import { RememberToday } from "@/components/before-today-card";
import { TreatmentIntelligenceCard } from "@/components/treatment-intelligence-card";
import type { BeforeToday } from "@/lib/sessions/before-today";
import type { TreatmentIntelligence } from "@/lib/sessions/treatment-intelligence";

const TZ = "America/Toronto";
const AT = "2026-01-01T03:00:00Z";
const STUDIO_DAY = "Dec 31, 2025";
const UTC_DAY = "Jan 1, 2026";
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("one session shows one date across the profile (studio time zone)", () => {
  it("a session at 03:00 UTC, late evening in a Toronto studio, reads Dec 31, 2025 in the stats and every card", () => {
    const stats = text(createElement(VisitSummary, {
      clientId: "c", lastVisit: { kind: "session", id: "s", at: AT }, lastChartedAt: AT, lastChartedSessionId: "s",
      next: null, chartedSessions: 1, timezone: TZ, timeFormat: "12h",
    }));
    const card = text(createElement(LastVisitCard, {
      clientId: "c", sessionId: "s", startedAt: AT, modality: "electrolysis", performerName: null, aftercareExplainedAt: null,
      totalMinutes: 15, isLatestSession: true, summary: null, unavailable: false, timeZone: TZ,
    }));
    const briefing = {
      unavailable: false, hasHistory: true,
      lastTreated: { startedAt: AT, modality: "electrolysis", areasLine: null, minutes: 15, probeLot: null },
      remember: { watchLines: ["Chin: start lower"], plan: null, hasNotes: true, sourceStartedAt: AT },
      response: { toleranceRating: null, reactionLabel: null, reactionNotes: null, hasAny: false },
    } as unknown as BeforeToday;
    const remember = text(createElement(RememberToday, { briefing, timeZone: TZ }));
    const intelligence = {
      charted: true,
      overall: { chartedSessions: 1, areasCharted: 1, minutes: 15, hairs: null, hairsPerMinute: null, firstTreated: AT, lastTreated: AT },
      areas: [{ name: "Chin", sessions: 1, minutes: 15, hairs: null, hairsPerMinute: null, firstTreated: AT, lastTreated: AT,
        latestFrequency: null, latestProbe: null, latestModeLabel: null, latestEnergyLevel: null, commonReactionLabel: null, latestWatchNote: null }],
      commonReactionLabel: null, latestReactionLabel: null, latestToleranceRating: null, latestWatchNote: null, latestPlan: null,
    } as unknown as TreatmentIntelligence;
    const intel = text(createElement(TreatmentIntelligenceCard, { intelligence, unavailable: false, timeZone: TZ }));
    for (const [name, out] of [["stats", stats], ["last charted card", card], ["remember for today", remember], ["treatment intelligence", intel]] as const) {
      expect(out, name).toContain(STUDIO_DAY);
      expect(out, name).not.toContain(UTC_DAY);
    }
  });

  it("the header's first-treated date uses the same studio formatter, not the UTC calendar day", () => {
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(page).not.toMatch(/firstTreated\.slice\(0, 10\)/);
    expect(page).toMatch(/First treated \{formatStudioDate\(firstTreated, studio\.timezone\)\}/);
  });

  it("treatment plan created and closed dates use the studio formatter", () => {
    const card = readFileSync("components/treatment-plans-card.tsx", "utf8");
    expect(card).toMatch(/formatStudioDateTime\(plan\.created_at, timeZone\)/);
    expect(card).toMatch(/formatStudioDateTime\(plan\.closed_at, timeZone\)/);
    expect(card).not.toMatch(/<FormattedDateTime iso=\{plan\./);
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(page.slice(page.indexOf("<TreatmentPlansCard"), page.indexOf("<TreatmentPlansCard") + 900)).toMatch(/timeZone=\{studio\.timezone\}/);
  });
});
