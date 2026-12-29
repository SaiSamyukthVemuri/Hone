import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TreatmentIntelligenceCard } from "@/components/treatment-intelligence-card";
import { areaTrends } from "@/lib/sessions/area-trends";
import { buildTreatmentIntelligence } from "@/lib/sessions/treatment-intelligence";

type Input = Parameters<typeof areaTrends>[0];
const timeZone = "America/Toronto";
const times = [
  "2026-02-26T13:00Z",
  "2026-03-02T03:00Z",
  "2026-03-03T14:00Z",
  "2026-03-05T15:00Z",
  "2026-03-08T14:00Z",
  "2026-03-12T03:00Z",
  "2026-03-14T14:00Z",
];
const sessions = times.map((started_at, i) => ({
  id: String(i), started_at, studio_id: "studio", client_id: "client",
  modality: "electrolysis" as const, record_status: "draft" as const, deleted_at: null,
  chart_completion_tracked: true, chart_completed_at: started_at,
}));
const blocks = sessions.map(({ id }, i) => ({
  id: "block" + id, session_id: id, primary_area: "Chin", side: "left",
  minutes_performed: i < 4 ? 40 : 20,
  electrolysis_entries: [{ hairs_treated: i < 4 ? 200 : 150, deleted_at: null }],
}));
const input: Input = {
  studioId: "studio", clientId: "client", timeZone,
  nowMs: Date.parse("2026-03-15T10:00Z"), sessions, blocks,
};

function trend(over: Partial<Input> = {}) {
  return areaTrends({ ...input, ...over })?.get("chin")?.[0];
}

function card(unavailable: boolean, trends = areaTrends(input)) {
  const intelligence = buildTreatmentIntelligence({
    sessionsNewestFirst: sessions.map((s) => ({ ...s, electrolysis_entries: [], laser_entries: [] })),
    blocks: blocks.map((b) => ({
      ...b, block_name: null, mode: null, apilus_modality: null, energy_level: null, machine_frequency: null,
      probe_label: null, tolerance_rating: null, reaction_type: null, caution_for_next_session: false,
      caution_note: null, entry_hairs: [100],
    })),
  });
  return renderToStaticMarkup(createElement(TreatmentIntelligenceCard, { timeZone, intelligence, trends, unavailable }));
}

describe("recent area comparisons in treatment history", () => {
  it("uses only the last six studio dates, including midnight and seasonal clock changes", () => {
    expect(trend({ blocks: [...blocks].reverse(), sessions: [...sessions].reverse() })).toEqual({
      label: "Left Chin · Electrolysis",
      previous: { dates: "1–5 Mar 2026", minutes: 40, hairs: 200, rate: 5, gap: 2 },
      latest: { dates: "8–14 Mar 2026", minutes: 20, hairs: 150, rate: 7.5, gap: 3 },
    });
  });

  it("combines same-day visits, blocks and live passes with a time-weighted rate", () => {
    const extra = { ...sessions[6], id: "more" };
    expect(trend({
      sessions: [...sessions, extra],
      blocks: [...blocks,
        { ...blocks[6], id: "another", session_id: "more", primary_area: " chin ",
          minutes_performed: 30, electrolysis_entries: [
            { hairs_treated: 90, deleted_at: null }, { hairs_treated: 60, deleted_at: null },
            { hairs_treated: 400, deleted_at: times[6] },
          ] },
        { ...blocks[6], id: "third", minutes_performed: 10 },
      ],
    })?.latest).toMatchObject({ minutes: 33.3, hairs: 250, rate: 7.5, gap: 3 });
  });

  it("withholds measurements shared across areas and incomplete measurements without substituting zero", () => {
    const shared = { ...blocks[6], structured_areas: [
      { area: "Chin", laterality: "left" as const }, { area: "Neck", laterality: "left" as const },
    ] };
    expect(trend({ blocks: [...blocks.slice(0, 6), shared] })?.latest)
      .toMatchObject({ minutes: null, hairs: null, rate: null, gap: 3 });
    expect(trend({ blocks: [...blocks.slice(0, 6), { ...blocks[6], minutes_performed: null }] })?.latest)
      .toMatchObject({ minutes: null, hairs: 150, rate: null });
    expect(trend({ blocks: [...blocks.slice(0, 6), { ...blocks[6], electrolysis_entries: [] }] })?.latest)
      .toMatchObject({ minutes: 20, hairs: null, rate: null });
  });

  it("never borrows the sixth date from a different side, modality or excluded visit", () => {
    const base = { sessions: sessions.slice(1), blocks: blocks.slice(1) };
    expect(trend({ ...base, blocks: [...blocks.slice(1, 6), { ...blocks[6], side: "right" }] })).toBeUndefined();
    for (const patch of [
      { modality: "laser" as const }, { deleted_at: times[6] }, { record_status: "void" as const },
      { chart_completed_at: null }, { started_at: "2026-03-16T13:00Z" }, { started_at: times[5] },
    ]) {
      expect(trend({ ...base, sessions: [...sessions.slice(1, 6), { ...sessions[6], ...patch }] })).toBeUndefined();
    }
  });

  it("omits the comparison when scope or identity is inconsistent", () => {
    expect(areaTrends({ ...input, studioId: "different" })).toBeNull();
    expect(areaTrends({ ...input, clientId: "different" })).toBeNull();
    expect(areaTrends({ ...input, blocks: [...blocks, blocks[0]] })).toBeNull();
    expect(areaTrends({ ...input, sessions: sessions.slice(1) })).toBeNull();
  });

  it("renders inside the existing area disclosure and respects the unavailable card", () => {
    const html = card(false);
    expect(html).toContain("Prior 3 dates");
    expect(html).toContain("Latest 3 dates");
    expect(html).toContain("8–14 Mar 2026");
    expect(html).toContain("7.5");
    expect(html).not.toContain("block6");
    expect(card(true)).not.toContain("Prior 3 dates");
    expect(card(false, new Map())).toContain("six treatment dates");
  });
});
