import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LastVisitCard } from "@/components/last-visit-card";
import { TreatmentIntelligenceCard } from "@/components/treatment-intelligence-card";
import { BeforeTodayCard } from "@/components/before-today-card";
import {
  buildBeforeToday,
  type BeforeTodayInput,
} from "@/lib/sessions/before-today";
import {
  buildLastSessionSummary,
  type ClinicalSummaryBlock,
} from "@/lib/sessions/clinical-summary";
import {
  buildTreatmentIntelligence,
  type IntelligenceBlockInput,
  type IntelligenceSessionInput,
} from "@/lib/sessions/treatment-intelligence";
function html(el: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(el);
}
const NEGATIVE_CLAIMS = [
  "No recorded visits yet.",
  "No charted treatments yet.",
  "No charted treatment history yet.",
  "No watch or plan notes recorded from the last treatment.",
  "Procedure record looks complete based on recorded fields.",
  "Setup not recorded",
  "Area not recorded",
];
function expectNoNegativeClaim(markup: string): void {
  for (const claim of NEGATIVE_CLAIMS) {
    expect(markup).not.toContain(claim);
  }
}
function cautionBlock(): ClinicalSummaryBlock & { id: string } {
  return {
    id: "block-1",
    sort_order: 0,
    block_name: null,
    primary_area: "Upper lip",
    side: null,
    custom_area_detail: null,
    mode: "thermo",
    apilus_modality: null,
    energy_level: 14,
    minutes_performed: 15,
    probe_label: "Ballet F3",
    tolerance_rating: 3,
    reaction_type: null,
    reaction_notes: null,
    caution_for_next_session: true,
    caution_note: "Start lower on upper lip; reacted at EL14.",
  } as ClinicalSummaryBlock & { id: string };
}
const CHARTED_SUMMARY = buildLastSessionSummary({
  blocks: [cautionBlock()],
  nextSessionNote: "Client started doxycycline — do not treat the jawline.",
});
function lastVisit(over: Record<string, unknown> = {}) {
  return createElement(LastVisitCard, {
    clientId: "client-1",
    sessionId: "session-1",
    startedAt: "2026-06-11T00:54:00Z",
    modality: "electrolysis",
    performerName: "Chloe",
    aftercareExplainedAt: null,
    totalMinutes: 15,
    isLatestSession: true,
    summary: CHARTED_SUMMARY,
    unavailable: false,
    ...over,
  } as Parameters<typeof LastVisitCard>[0]);
}
function beforeTodayInput(over: Partial<BeforeTodayInput> = {}): BeforeTodayInput {
  return {
    lastTreatment: {
      startedAt: "2026-06-11T00:54:00Z",
      modality: "electrolysis",
      areaNames: ["Upper lip"],
      aftercareExplainedAt: "2026-06-11T01:00:00Z",
      blockLots: ["460941"],
      blockMinutes: [15],
      blockReactionNotes: ["Settled within an hour."],
    },
    watchPlan: {
      watchLines: CHARTED_SUMMARY.watchLines,
      nextSessionNote: CHARTED_SUMMARY.nextSessionNote,
    },
    intelligence: {
      latestReactionLabel: "Mild redness",
      latestToleranceRating: 3,
      areas: [],
    },
    client: {
      dateOfBirth: "1990-01-01",
      phone: "555-0100",
      address: "1 Elm St",
    },
    ...over,
  };
}
const INTEL_SESSION: IntelligenceSessionInput = {
  id: "session-1",
  started_at: "2026-06-11T00:54:00Z",
  record_status: "draft",
  next_session_note: "Client started doxycycline — do not treat the jawline.",
  electrolysis_entries: [],
  laser_entries: [],
};
const INTEL_BLOCK: IntelligenceBlockInput = {
  session_id: "session-1",
  primary_area: "Upper lip",
  block_name: null,
  mode: "thermo",
  apilus_modality: null,
  energy_level: 14,
  machine_frequency: "27.12 MHz",
  probe_label: "Ballet F3",
  minutes_performed: 15,
  tolerance_rating: 3,
  reaction_type: "mild_redness",
  caution_for_next_session: true,
  caution_note: "Start lower on upper lip; reacted at EL14.",
  entry_hairs: [40],
};
const INTEL_WITH_HISTORY = buildTreatmentIntelligence({
  sessionsNewestFirst: [INTEL_SESSION],
  blocks: [INTEL_BLOCK],
});
const INTEL_EMPTY = buildTreatmentIntelligence({
  sessionsNewestFirst: [],
  blocks: [],
});
describe("read SUCCESS: recorded history still renders", () => {
  it("Last visit renders the charted areas and the caution band", () => {
    const markup = html(lastVisit());
    expect(markup).toContain("Upper lip");
    expect(markup).toContain("Start lower on upper lip");
    expect(markup).toContain("do not treat the jawline");
    expect(markup).not.toContain("could not be loaded");
  });
  it("Treatment Intelligence renders the recorded stats", () => {
    const markup = html(
      createElement(TreatmentIntelligenceCard, { timeZone: "America/Toronto",
        intelligence: INTEL_WITH_HISTORY,
        unavailable: false,
      }),
    );
    expect(markup).toContain("Charted sessions");
    expect(markup).not.toContain("No charted treatment history yet.");
    expect(markup).not.toContain("could not be loaded");
  });
  it("Before today renders the watch note and the plan", () => {
    const briefing = buildBeforeToday(beforeTodayInput());
    expect(briefing.unavailable).toBe(false);
    expect(briefing.hasHistory).toBe(true);
    const markup = html(createElement(BeforeTodayCard, { timeZone: "America/Toronto", briefing }));
    expect(markup).toContain("Start lower on upper lip");
    expect(markup).toContain("do not treat the jawline");
    expect(markup).not.toContain("could not be loaded");
  });
});
describe("read SUCCESS + genuinely no history: the truthful none-state stays", () => {
  it("Before today still says 'No charted treatment history yet.'", () => {
    const briefing = buildBeforeToday(
      beforeTodayInput({ lastTreatment: null, watchPlan: null }),
    );
    expect(briefing.unavailable).toBe(false);
    const markup = html(createElement(BeforeTodayCard, { timeZone: "America/Toronto", briefing }));
    expect(markup).toContain("No charted treatment history yet.");
    expect(markup).not.toContain("could not be loaded");
  });
});
describe("read FAILURE renders an explicit unavailable state", () => {
  it("Last visit: unavailable, and no negative clinical claim", () => {
    const markup = html(
      lastVisit({
        sessionId: null,
        startedAt: null,
        summary: null,
        unavailable: true,
      }),
    );
    expect(markup).toContain("Clinical history could not be loaded.");
    expect(markup).toContain('data-testid="last-visit-unavailable"');
    expectNoNegativeClaim(markup);
  });
  it("Last visit: unavailable wins even if a session row survived", () => {
    const markup = html(lastVisit({ summary: null, unavailable: true }));
    expect(markup).toContain("Clinical history could not be loaded.");
    expect(markup).not.toContain("Open the session for full treatment details.");
    expectNoNegativeClaim(markup);
  });
});
describe("Watch/Plan absence is NOT asserted under read failure", () => {
  it("Before today never says the last treatment had no watch or plan notes", () => {
    const briefing = buildBeforeToday(
      beforeTodayInput({
        lastTreatment: null,
        watchPlan: null,
        intelligence: {
          latestReactionLabel: null,
          latestToleranceRating: null,
          areas: [],
        },
        clinicalUnavailable: true,
      }),
    );
    expect(briefing.unavailable).toBe(true);
    const markup = html(createElement(BeforeTodayCard, { timeZone: "America/Toronto", briefing }));
    expect(markup).toContain("Clinical history could not be loaded.");
    expect(markup).toContain('data-testid="before-today-unavailable"');
    expectNoNegativeClaim(markup);
  });
  it("caution fields cannot disappear into a confident none", () => {
    const recorded = html(
      createElement(BeforeTodayCard, {
        timeZone: "America/Toronto",
        briefing: buildBeforeToday(beforeTodayInput()),
      }),
    );
    const noCaution = html(
      createElement(BeforeTodayCard, {
        timeZone: "America/Toronto",
        briefing: buildBeforeToday(
          beforeTodayInput({ watchPlan: { watchLines: [], nextSessionNote: null } }),
        ),
      }),
    );
    const failed = html(
      createElement(BeforeTodayCard, {
        timeZone: "America/Toronto",
        briefing: buildBeforeToday(
          beforeTodayInput({
            lastTreatment: null,
            watchPlan: null,
            clinicalUnavailable: true,
          }),
        ),
      }),
    );
    expect(recorded).toContain("Start lower on upper lip");
    expect(noCaution).toContain(
      "No watch or plan notes recorded from the last treatment.",
    );
    expect(failed).not.toContain(
      "No watch or plan notes recorded from the last treatment.",
    );
    expectNoNegativeClaim(failed);
    expect(failed).not.toBe(noCaution);
  });
  it("does not claim the procedure record is complete", () => {
    const briefing = buildBeforeToday(
      beforeTodayInput({ lastTreatment: null, clinicalUnavailable: true }),
    );
    expect(briefing.reminders).toEqual([]);
    const markup = html(createElement(BeforeTodayCard, { timeZone: "America/Toronto", briefing }));
    expect(markup).not.toContain(
      "Procedure record looks complete based on recorded fields.",
    );
    expectNoNegativeClaim(markup);
  });
  it("keeps client-record reminders, which loaded successfully", () => {
    const briefing = buildBeforeToday(
      beforeTodayInput({
        lastTreatment: null,
        clinicalUnavailable: true,
        client: { dateOfBirth: null, phone: null, address: null },
      }),
    );
    expect(briefing.reminders).toEqual([
      "Client date of birth not recorded",
      "Client phone not recorded",
      "Client address not recorded",
    ]);
    expect(briefing.reminders).not.toContain(
      "Aftercare/risks not marked on the last session",
    );
    expect(briefing.reminders).not.toContain(
      "Treatment area not recorded on the last session",
    );
    const markup = html(createElement(BeforeTodayCard, { timeZone: "America/Toronto", briefing }));
    expect(markup).toContain("Client date of birth not recorded");
    expectNoNegativeClaim(markup);
  });
});
describe("Treatment Intelligence read failure is not a numeric/known-empty result", () => {
  it("renders unavailable instead of the empty-history statement", () => {
    const markup = html(
      createElement(TreatmentIntelligenceCard, { timeZone: "America/Toronto",
        intelligence: INTEL_EMPTY,
        unavailable: true,
      }),
    );
    expect(markup).toContain("Clinical history could not be loaded.");
    expect(markup).toContain('data-testid="treatment-intelligence-unavailable"');
    expectNoNegativeClaim(markup);
  });
  it("renders no zeroed stats", () => {
    const markup = html(
      createElement(TreatmentIntelligenceCard, { timeZone: "America/Toronto",
        intelligence: buildTreatmentIntelligence({
          sessionsNewestFirst: [INTEL_SESSION],
          blocks: [],
        }),
        unavailable: true,
      }),
    );
    expect(markup).not.toContain("Charted sessions");
    expect(markup).not.toContain("Treatment areas charted");
    expect(markup).not.toContain("Not recorded");
    expectNoNegativeClaim(markup);
  });
});
describe("buildBeforeToday: unavailable dominates every derived field", () => {
  it("returns unavailable and no clinical claim, whatever was passed in", () => {
    const briefing = buildBeforeToday(
      beforeTodayInput({ clinicalUnavailable: true }),
    );
    expect(briefing.unavailable).toBe(true);
    expect(briefing.lastTreated).toBeNull();
    expect(briefing.setup).toBeNull();
    expect(briefing.latestSetupLine).toBeNull();
    expect(briefing.remember.hasNotes).toBe(false);
    expect(briefing.response.hasAny).toBe(false);
    expect(briefing.hasHistory).toBe(false);
  });
  it("defaults to available so the dashboard preview caller is unchanged", () => {
    expect(buildBeforeToday(beforeTodayInput()).unavailable).toBe(false);
  });
});
const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const PAGE = read("app/(app)/clients/[id]/page.tsx");
const CARD = read("components/before-today-card.tsx");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\/|^\s*\{?\/\*|^\s*\*/.test(l))
    .join("\n");
const PAGE_CODE = codeOnly(PAGE);
describe("the client profile preserves both session_blocks read errors", () => {
  it("destructures `error` on the last-treatment read and flags it", () => {
    expect(PAGE_CODE).toMatch(
      /const \{ data: recentBlocks, error: recentBlocksError \} =/,
    );
    expect(PAGE_CODE).toMatch(
      /if \(recentBlocksError \|\| \(recentBlocks\?\.length \?\? 0\) >= 1000\) \{[\s\S]{0,400}?clinicalHistoryUnavailable = true;/,
    );
  });
  it("reads the intelligence blocks through the chunked reader and flags a failed read", () => {
    expect(PAGE_CODE).toMatch(
      /const intelRead = await readProfileIntelligenceBlocks<IntelBlockRow>\(/,
    );
    expect(PAGE_CODE).toMatch(
      /if \(!intelRead\.ok\) \{[\s\S]{0,400}?intelligenceUnavailable = true;/,
    );
  });
  it("never builds the summaries from a failed read", () => {
    expect(PAGE_CODE).toMatch(
      /clinicalHistoryUnavailable = true;\s*\} else \{/,
    );
    expect(PAGE_CODE).toMatch(/intelligenceUnavailable = true;\s*\} else \{/);
  });
  it("passes each flag to the surface it belongs to", () => {
    expect(PAGE_CODE).toMatch(/unavailable=\{clinicalHistoryUnavailable\}/);
    expect(PAGE_CODE).toMatch(/unavailable=\{intelligenceUnavailable\}/);
    expect(PAGE_CODE).toMatch(
      /clinicalUnavailable:\s*clinicalHistoryUnavailable \|\| intelligenceUnavailable/,
    );
    // The Sessions block moved into SessionsTab; page.tsx hands it the same flag.
    expect(PAGE_CODE).toMatch(/<SessionsTab[\s\S]*?clinicalHistoryUnavailable=\{clinicalHistoryUnavailable\}/);
    expect(read("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx")).toMatch(
      /\{clinicalHistoryUnavailable && <ClinicalUnavailableNotice/,
    );
  });
  it("logs classification only — never clinical text or the raw message", () => {
    const logger = PAGE.slice(
      PAGE.indexOf("function logClinicalReadFailure("),
      PAGE.indexOf("function formatPrice("),
    );
    expect(logger).toMatch(/code: typeof code === "string" \? code : null/);
    expect(logger).not.toMatch(/\.message/);
    expect(logger).not.toMatch(/client\.|client_id|caution|notes|email|name/);
  });
  it("shares the existing block query between the Overview recap and the visible Sessions page", () => {
    expect(PAGE_CODE.match(/\.from\("session_blocks"\)/g)?.length).toBe(1);
    expect(PAGE_CODE.match(/readProfileIntelligenceBlocks</g)?.length).toBe(1);
    const INTEL_CODE = codeOnly(read("lib/clients/profile-intelligence-blocks.ts"));
    expect(INTEL_CODE.match(/\.from\("session_blocks"\)/g)?.length).toBe(1);
    expect(PAGE_CODE).toMatch(
      /if \(needsLastTreatment && summarySessionIds\.length > 0\) \{/,
    );
    expect(PAGE_CODE).toMatch(/needsSessionsData\s+\? getAppointmentsForClientProfile\(studio\.id, client\.id\)\.then\(startTimeline\)\s+: null/);
    expect(PAGE_CODE).toMatch(/const startTimeline = [\s\S]{0,130}?const sessionTimeline = planSessionTimeline\(sessions, appointmentTimeline, visitNowMs, sp\.sessions_page\)/);
    expect(PAGE_CODE).toMatch(/\.in\("session_id", summarySessionIds\)/);
    expect(PAGE_CODE).toMatch(/summarySessionIds = \[\.\.\.new Set\(\[\.\.\.recentSessions\.map[\s\S]{0,90}?visibleTimelineSessionIds/);
    // The charted-sessions stat sits above the tabs, so the intelligence read serves every tab.
    expect(PAGE_CODE).toMatch(/if \(sessions\.length > 0\) \{/);
    expect(PAGE_CODE).not.toMatch(/service_role|createServiceClient/);
  });
});
describe("the Before today card checks unavailable BEFORE hasHistory", () => {
  it("orders the branches so a failed read cannot reach the none-state", () => {
    const unavailableAt = CARD.indexOf("briefing.unavailable ?");
    const hasHistoryAt = CARD.indexOf("!briefing.hasHistory ?");
    expect(unavailableAt).toBeGreaterThan(-1);
    expect(hasHistoryAt).toBeGreaterThan(unavailableAt);
  });
});
