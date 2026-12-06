import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildBeforeToday,
  type BeforeTodayInput,
} from "@/lib/sessions/before-today";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const CARD = read("components/before-today-card.tsx");
function input(over: Partial<BeforeTodayInput> = {}): BeforeTodayInput {
  return {
    lastTreatment: {
      startedAt: "2026-06-11T00:54:00Z",
      modality: "electrolysis",
      areaNames: ["Upper lip", "Chin"],
      aftercareExplainedAt: "2026-06-11T01:00:00Z",
      blockLots: ["460941", "460941"],
      blockMinutes: [15, 15],
      blockReactionNotes: [null, "Settled within an hour."],
    },
    watchPlan: {
      watchLines: ["start lower next time and check sensitivity"],
      nextSessionNote: "Start lower on upper lip.",
    },
    intelligence: {
      latestReactionLabel: "Mild redness",
      latestToleranceRating: 3,
      areas: [
        {
          name: "Chin",
          sessions: 2,
          areasCharted: 2,
          minutes: 30,
          hairs: 200,
          hairsPerMinute: 6.7,
          firstTreated: "2026-06-01T10:00:00Z",
          lastTreated: "2026-06-11T00:54:00Z",
          latestFrequency: "27.12 MHz",
          latestProbe: "Ballet F3",
          latestModeLabel: "Thermolysis",
          latestEnergyLevel: 14,
          commonReactionLabel: "Mild redness",
          latestWatchNote: null,
        },
      ],
    },
    client: {
      dateOfBirth: "1990-01-01",
      phone: "555-1234",
      address: "1 Main St",
    },
    ...over,
  };
}
describe("buildBeforeToday", () => {
  it("no charted history returns the empty briefing", () => {
    const b = buildBeforeToday(input({ lastTreatment: null }));
    expect(b.hasHistory).toBe(false);
    expect(b.lastTreated).toBeNull();
    expect(b.setup).toBeNull();
    expect(b.response.hasAny).toBe(false);
    expect(b.reminders).toEqual([]);
  });
  it("last treated joins areas naturally and keeps the date", () => {
    const b = buildBeforeToday(input());
    expect(b.lastTreated?.areasLine).toBe("Upper lip and Chin");
    expect(b.lastTreated?.startedAt).toBe("2026-06-11T00:54:00Z");
    const single = buildBeforeToday(
      input({
        lastTreatment: {
          ...input().lastTreatment!,
          areaNames: ["Chin"],
        },
      }),
    );
    expect(single.lastTreated?.areasLine).toBe("Chin");
  });
  it("remember today carries watch/plan only; empty watch+plan flags hasNotes false", () => {
    const b = buildBeforeToday(input());
    expect(b.remember.hasNotes).toBe(true);
    expect(b.remember.watchLines).toEqual([
      "start lower next time and check sensitivity",
    ]);
    expect(b.remember.plan).toBe("Start lower on upper lip.");
    const none = buildBeforeToday(
      input({ watchPlan: { watchLines: [], nextSessionNote: null } }),
    );
    expect(none.remember.hasNotes).toBe(false);
    expect(none.remember.plan).toBeNull();
  });
  it("client response carries tolerance, reaction, and the last treatment's reaction notes", () => {
    const b = buildBeforeToday(input());
    expect(b.response).toEqual({
      toleranceRating: 3,
      reactionLabel: "Mild redness",
      reactionNotes: "Settled within an hour.",
      hasAny: true,
    });
    const none = buildBeforeToday(
      input({
        intelligence: {
          latestReactionLabel: null,
          latestToleranceRating: null,
          areas: input().intelligence.areas,
        },
        lastTreatment: {
          ...input().lastTreatment!,
          blockReactionNotes: [null, "  "],
        },
      }),
    );
    expect(none.response.hasAny).toBe(false);
    expect(none.response.reactionNotes).toBeNull();
  });
  it("last treatment snapshot sums recorded minutes and keeps distinct probe lots", () => {
    const b = buildBeforeToday(input());
    expect(b.lastTreated?.minutes).toBe(30);
    expect(b.lastTreated?.probeLot).toBe("460941");
    const mixed = buildBeforeToday(
      input({
        lastTreatment: {
          ...input().lastTreatment!,
          blockLots: ["A1", "B2", null],
          blockMinutes: [null, 0, -5],
        },
      }),
    );
    expect(mixed.lastTreated?.probeLot).toBe("A1, B2");
    expect(mixed.lastTreated?.minutes).toBeNull();
  });
  it("latest recorded setup comes from the most recently treated area; missing -> null", () => {
    const b = buildBeforeToday(input());
    expect(b.setup).toEqual({
      frequency: "27.12 MHz",
      probe: "Ballet F3",
      modeLabel: "Thermolysis",
      energyLevel: 14,
      areaName: "Chin",
    });
    expect(b.latestSetupLine).toBe("27.12 MHz · Ballet F3 · Thermolysis · EL 14");
    const empty = buildBeforeToday(
      input({
        intelligence: { ...input().intelligence, areas: [] },
      }),
    );
    expect(empty.setup).toBeNull();
    expect(empty.latestSetupLine).toBeNull();
  });
  it("record reminders mirror the completeness rules", () => {
    const complete = buildBeforeToday(input());
    expect(complete.reminders).toEqual([]);
    const messy = buildBeforeToday(
      input({
        lastTreatment: {
          ...input().lastTreatment!,
          aftercareExplainedAt: null,
          blockLots: [null, "1"],
        },
        client: { dateOfBirth: null, phone: "  ", address: null },
      }),
    );
    expect(messy.reminders).toEqual([
      "Probe lot number needed before the procedure record is complete",
      "Aftercare/risks not marked on the last session",
      "Client date of birth not recorded",
      "Client phone not recorded",
      "Client address not recorded",
    ]);
    const noAreas = buildBeforeToday(
      input({
        lastTreatment: {
          ...input().lastTreatment!,
          blockLots: [],
        },
      }),
    );
    expect(noAreas.reminders).toContain(
      "Treatment area not recorded on the last session",
    );
  });
});
describe("imported treatment memory in Before Today (PR #259)", () => {
  const importedStart = CARD.indexOf("importedMemory?.hasItems");
  const importedSection = CARD.slice(importedStart);
  it("renders a clearly labelled, provenance-noted section gated on hasItems", () => {
    expect(importedStart).toBeGreaterThan(-1);
    expect(importedSection).toMatch(/Imported treatment memory/);
    expect(importedSection).toMatch(/IMPORTED_PROVENANCE_NOTE/);
    expect(importedSection).toMatch(/History imported from paper, Jane, or a spreadsheet/);
  });
  it("shows safe useful fields and skips empties", () => {
    for (const field of [
      "m.sourceLabel",
      "m.dateLabel",
      "m.treatmentAreaText",
      "m.modality",
      "m.probeLot",
      "m.toleranceText",
      "m.reactionText",
      "m.cautionNote",
      "m.nextVisitNote",
      "m.importedNote",
      "m.aftercareMarked === true",
    ]) {
      expect(importedSection).toContain(field);
    }
  });
  it("shows a 'latest N of M' line only when more imported records exist than displayed", () => {
    expect(importedSection).toMatch(/totalFound > importedMemory\.items\.length/);
    expect(importedSection).toMatch(/Showing the latest/);
  });
  it("uses no clinical-advice / false-assurance wording in the imported section", () => {
    expect(importedSection).not.toMatch(/\bverified\b/i);
    expect(importedSection).not.toMatch(/\bcomplete\b/i);
    expect(importedSection).not.toMatch(/\bsafe\b|\bunsafe\b/i);
    expect(importedSection).not.toMatch(/recommend/i);
    expect(importedSection).not.toMatch(/diagnos/i);
    expect(importedSection).not.toMatch(/should treat/i);
    expect(importedSection).not.toMatch(/\bcaused\b/i);
    expect(importedSection).not.toMatch(/compliance/i);
  });
});
