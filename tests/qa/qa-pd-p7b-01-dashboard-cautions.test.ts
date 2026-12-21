// PD-P7B-01: every relevant clinical caution is discoverable from the dashboard row; the first shows, the rest sit behind "+N more".
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildLastSessionSummary, type ClinicalSummaryBlock } from "@/lib/sessions/clinical-summary";
import { compactBeforeToday } from "@/lib/dashboard/before-today-previews";
import { buildTodayWorkflow, type TodayWorkflowInput } from "@/lib/dashboard/today-workflow";
import { RowSafetyLines } from "@/app/(app)/dashboard/row-safety-lines";
import type { BeforeToday } from "@/lib/sessions/before-today";

const block = (o: Partial<ClinicalSummaryBlock>) => ({
  sort_order: 0, block_name: null, primary_area: null, side: null, custom_area_detail: null, mode: "thermo", apilus_modality: null, energy_level: null,
  minutes_performed: 15, probe_label: null, tolerance_rating: null, reaction_type: null, reaction_notes: null, caution_for_next_session: false, caution_note: null, ...o,
}) as ClinicalSummaryBlock;
const briefing = (watchLines: string[], plan: string | null = null) => ({
  unavailable: false, hasHistory: true,
  lastTreated: { startedAt: "2026-06-11T00:54:00Z", modality: "electrolysis", areasLine: "x", minutes: 30, probeLot: "1" },
  remember: { watchLines, plan, hasNotes: watchLines.length > 0 || !!plan, sourceStartedAt: null },
  response: { toleranceRating: null, reactionLabel: null, reactionNotes: null, hasAny: false },
  setup: { frequency: null, probe: null, modeLabel: null, energyLevel: null, areaName: null }, latestSetupLine: null, reminders: ["Consent form not signed"],
}) as unknown as BeforeToday;
const input = (o: Partial<TodayWorkflowInput>): TodayWorkflowInput => ({
  appointmentId: "a1", clientId: "c1", clientName: "Synthetic Client", timeLabel: "10:00 AM", status: "booked", serviceName: null, unavailable: false, hasHistory: true,
  nextVisitNote: null, cautionNote: null, setupLine: null, reminders: [], intake: "reviewed", charting: "none", ...o,
} as TodayWorkflowInput);

const watch = buildLastSessionSummary({
  blocks: [block({ primary_area: "underarm", side: "left", caution_note: "keloid risk, test patch first" }), block({ sort_order: 1, primary_area: "chin", caution_note: "start lower" }), block({ sort_order: 2, block_name: "Upper lip", caution_for_next_session: true })],
  nextSessionNote: "Book 4 weeks out",
}).watchLines;

describe("PD-P7B-01: all cautions reach the dashboard row", () => {
  it("the preview carries every caution in order, the first still leading", () => {
    const p = compactBeforeToday(briefing(watch, "Book 4 weeks out"));
    expect(p.cautionNote).toBe("Left underarm: keloid risk, test patch first");
    expect(p.cautionNotes).toEqual(watch);
    expect(p.cautionNotes).toHaveLength(3);
  });

  it("the workflow item keeps every distinct caution, separate from the plan and the record reminders", () => {
    const p = compactBeforeToday(briefing(watch, "Book 4 weeks out"));
    const [item] = buildTodayWorkflow([input({ cautionNote: p.cautionNote, cautionNotes: p.cautionNotes, nextVisitNote: p.nextVisitNote, reminders: p.reminders })]).items;
    expect(item.caution).toBe(watch[0]);
    expect(item.cautions).toEqual(watch);
    expect(item.remember).toBe("Book 4 weeks out");
    expect(item.cautions).not.toContain("Book 4 weeks out");
    expect(item.missingRecords.some((r) => item.cautions.includes(r))).toBe(false);
  });

  it("duplicates and blanks collapse; a single caution has no more-indicator", () => {
    const [item] = buildTodayWorkflow([input({ cautionNote: " Chin: start lower ", cautionNotes: ["Chin: start lower", "  "] })]).items;
    expect(item.cautions).toEqual(["Chin: start lower"]);
    const out = renderToStaticMarkup(createElement(RowSafetyLines, { pinnedNotes: null, unavailable: false, caution: item.caution, moreCautions: item.cautions.slice(1) }));
    expect(out).toContain("Caution: Chin: start lower");
    expect(out).not.toContain("today-row-more-cautions");
  });

  it("the row shows the first caution and an expandable +2 more with area, side and details", () => {
    const out = renderToStaticMarkup(createElement(RowSafetyLines, {
      pinnedNotes: [{ id: "p1", text: "Prefers the left door" }], unavailable: false, caution: watch[0], moreCautions: watch.slice(1),
    }));
    expect(out).toContain(`Caution: ${watch[0]}`);
    expect(out).toContain('data-testid="today-row-more-cautions"');
    expect(out).toMatch(/<details[^>]*>.*<summary[^>]*>\+2 more cautions<\/summary>/);
    expect(out).toContain("Caution: chin: start lower");
    expect(out).toContain("Caution: Upper lip: flagged to watch.");
    expect(out).toContain("Left underarm");
    expect(out.indexOf("Pinned notes")).toBeLessThan(out.indexOf("today-row-caution"));
    expect(out.match(/Prefers the left door/g)).toHaveLength(1);
  });

  it("one more reads in the singular", () => {
    const out = renderToStaticMarkup(createElement(RowSafetyLines, { pinnedNotes: null, unavailable: false, caution: "A: x", moreCautions: ["B: y"] }));
    expect(out).toContain("+1 more caution<");
  });
});

describe("PD-P7B-01: the extra cautions are reachable on a row that opens the appointment", () => {
  it("the disclosure sits above the row's full-size appointment link and only as wide as its content", async () => {
    const { RowSafetyLines } = await import("@/app/(app)/dashboard/row-safety-lines");
    const html = renderToStaticMarkup(createElement(RowSafetyLines, {
      pinnedNotes: null, unavailable: false, caution: "Latex allergy", cautionSource: null,
      moreCautions: ["Pacemaker"], lastTreatment: null,
    }));
    const details = html.match(/<details[^>]*data-testid="today-row-more-cautions"[^>]*>/)?.[0] ?? "";
    const cls = details.match(/class="([^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(cls).toEqual(expect.arrayContaining(["relative", "z-10", "w-fit", "max-w-full"]));
    const summary = html.match(/<summary[^>]*class="([^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(cls).toContain("text-xs");
    expect(summary).toEqual(expect.arrayContaining(["py-3.5", "pointer-fine:py-1"]));
    expect(summary).not.toContain("flex");
  });
});
