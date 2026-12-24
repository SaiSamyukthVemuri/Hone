import { describe, expect, it } from "vitest";
import { buildLastSessionSummary, type ClinicalSummaryBlock } from "@/lib/sessions/clinical-summary";
import { compactBeforeToday } from "@/lib/dashboard/before-today-previews";
import type { BeforeToday } from "@/lib/sessions/before-today";
import { consentRowState, summarizeConsent } from "@/lib/consent/signature-status";

function block(over: Partial<ClinicalSummaryBlock>): ClinicalSummaryBlock {
  return {
    sort_order: 0, block_name: null, primary_area: null, side: null, custom_area_detail: null,
    mode: "thermo", apilus_modality: null, energy_level: null, minutes_performed: 15, probe_label: null,
    tolerance_rating: null, reaction_type: null, reaction_notes: null,
    caution_for_next_session: false, caution_note: null, ...over,
  } as ClinicalSummaryBlock;
}

function briefingWith(watchLines: string[]): BeforeToday {
  return {
    unavailable: false, hasHistory: true,
    lastTreated: { startedAt: "2026-06-11T00:54:00Z", modality: "electrolysis", areasLine: "Chin and Underarm", minutes: 30, probeLot: "1" },
    remember: { watchLines, plan: null, hasNotes: watchLines.length > 0, sourceStartedAt: null },
    response: { toleranceRating: null, reactionLabel: null, reactionNotes: null, hasAny: false },
    setup: { frequency: null, probe: null, modeLabel: null, energyLevel: null, areaName: null },
    latestSetupLine: null, reminders: [],
  } as unknown as BeforeToday;
}

describe("QA-P7B: cautions from one session across screens", () => {
  it("client page summary lists every flagged area", () => {
    const s = buildLastSessionSummary({
      blocks: [
        block({ sort_order: 0, block_name: "Chin", caution_note: "start lower" }),
        block({ sort_order: 1, block_name: "Underarm", caution_note: "keloid risk, test patch first" }),
      ],
      nextSessionNote: null,
    });
    expect(s.watchLines).toEqual(["Chin: start lower", "Underarm: keloid risk, test patch first"]);
  });

  it("PD-P7B-01: dashboard row leads with the first caution and carries the rest", () => {
    const p = compactBeforeToday(briefingWith(["Chin: start lower", "Underarm: keloid risk, test patch first"]));
    expect(p.cautionNote).toBe("Chin: start lower");
    expect(p.cautionNotes).toEqual(["Chin: start lower", "Underarm: keloid risk, test patch first"]);
  });
});

describe("QA-P7B: a treatment consent signed on an older version", () => {
  const tmpl = { id: "t1", title: "Treatment consent", form_type: "treatment_consent", version: 2 };
  const sig = { template_version: 1 };

  it("staff screens count it as outdated and needing attention", () => {
    expect(consentRowState(tmpl, sig)).toBe("outdated");
    expect(summarizeConsent([tmpl], new Map([["t1", sig]])).needsAttention).toBe(1);
  });
});
