import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppointmentPrepMemoryCard } from "@/components/appointment-prep-memory-card";
import { BeforeTodayCard } from "@/components/before-today-card";
import { LastTreatmentMemoryCard } from "@/components/last-treatment-memory-card";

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
