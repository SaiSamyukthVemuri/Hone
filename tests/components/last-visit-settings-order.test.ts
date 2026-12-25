import { readFileSync } from "node:fs";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppointmentPrepMemoryCard } from "@/components/appointment-prep-memory-card";
import { BeforeTodayCard } from "@/components/before-today-card";
import { LastTreatmentMemoryCard } from "@/components/last-treatment-memory-card";
import { AreaSummaries } from "@/components/last-session-summary";
import { LastVisitCard } from "@/components/last-visit-card";
import { buildLastSessionSummary, type ClinicalSummaryBlock } from "@/lib/sessions/clinical-summary";

const FREQUENCY = "27.12 MHz";
const MODE = "Thermolysis";
const MODALITY = "PicoFlash";
const PROBE = "Ballet Gold F3";
const LOT = "460941";

const order = (el: ReactElement, words: string[]) => {
  const text = renderToStaticMarkup(el).replace(/<[^>]+>/g, " ");
  const at = words.map((w) => text.indexOf(w));
  expect(at.every((i) => i >= 0), `${words} in ${text}`).toBe(true);
  return words.map((_, i) => i).sort((a, b) => at[a] - at[b]).map((i) => words[i]);
};

const setup = { frequency: FREQUENCY, modeLabel: MODE, modalityLabel: MODALITY, probeLine: PROBE, energyLevel: 14, readings: [{ field: "energy_level", value: "EL 14" }] };
const base = { sessionId: "s0", startedAt: "2026-12-01T15:00:00Z", modality: "electrolysis", areaHeadline: "Chin", totalMinutes: 15, totalHairs: null };
const notes = { general: [], forNextVisit: null, cautions: [], additional: [], responses: [], hasAny: false };

describe("last visit settings read MHz, mode, modality, then probe (HON-8, Chloe)", () => {
  const wanted = [FREQUENCY, MODE, MODALITY, PROBE];

  it("on the chart's last treatment card", () => {
    const area = { key: "a", areaLabel: "Chin", passCount: 1, ...setup, minutes: 15, hairs: null, numbing: null };
    const memory = { ...base, areas: [area], watchLines: [], plan: null, consultationNote: null, skinHairNote: null, blocklessNote: null, supersededByEmptySession: false };
    expect(order(h(LastTreatmentMemoryCard, { clientId: "c1", memory: memory as never, notesHref: "/n" }), wanted)).toEqual(wanted);
  });

  it.each([true, false])("on the appointment preparation card (dashboard form: %s)", (dashboard) => {
    const outcome = { minutes: 15, hairs: null, numbing: null, toleranceLine: null, responseLine: null, responseNote: null, cautionNote: null, cautionFlag: false, notes: null };
    const area = { key: "a", areaLabel: "Chin", areaParts: ["Chin"], passCount: 1, setup, outcome, setupRecorded: true, settingsChangedDuringSession: false, changedPasses: [] };
    const memory = { ...base, areas: [area], notes, supersededByEmptySession: false };
    expect(order(h(AppointmentPrepMemoryCard, { clientId: "c1", memory: memory as never, embedded: dashboard, showFullChartLink: !dashboard }), wanted)).toEqual(wanted);
  });

  it("on the client page's last visit card, and on the settings line of the visit list and the start page", () => {
    const block = {
      sort_order: 1, block_name: null, primary_area: "Chin", side: null, custom_area_detail: null, mode: "thermo", apilus_modality: "Picoflash",
      machine_frequency: FREQUENCY, energy_level: 14, minutes_performed: 15, probe_label: PROBE, tolerance_rating: null, reaction_type: null,
      reaction_notes: null, caution_for_next_session: false, caution_note: null,
    } satisfies ClinicalSummaryBlock & { machine_frequency: string };
    const summary = buildLastSessionSummary({ blocks: [block], nextSessionNote: null });
    const card = h(LastVisitCard, {
      clientId: "c1", sessionId: "s0", startedAt: base.startedAt, modality: "electrolysis", performerName: null, aftercareExplainedAt: null,
      totalMinutes: 15, isLatestSession: true, summary, unavailable: false, timeZone: "America/Toronto",
    });
    expect(order(card, wanted)).toEqual(wanted);
    expect(order(h(AreaSummaries, { summary }), wanted)).toEqual(wanted);
  });

  it("the client page reads the MHz of its visits", () => {
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    const read = page.split("\n").filter((l) => l.includes('"id, session_id, sort_order'));
    expect(read).toHaveLength(1);
    expect(read[0]).toContain("machine_frequency");
  });

  it("on the before today card, with the lot after the probe", () => {
    const briefing = {
      lastTreated: { startedAt: base.startedAt, modality: "electrolysis", areas: ["Chin"], areaNames: ["Chin"], probeLot: LOT, minutes: 15 },
      setup: { areaName: "Chin", frequency: FREQUENCY, probe: PROBE, modeLabel: MODE, energyLevel: 14 },
      hasHistory: true, response: { hasAny: false }, remember: { hasNotes: false, watchLines: [] }, latestSetupLine: null, reminders: [], unavailable: false,
    };
    const words = [FREQUENCY, MODE, PROBE, LOT];
    expect(order(h(BeforeTodayCard, { timeZone: "America/Toronto", briefing: briefing as never }), words)).toEqual(words);
  });
});
