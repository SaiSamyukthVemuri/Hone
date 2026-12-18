import {
  buildTreatmentSetupDraftPatch,
  firstLiveEntry,
  type SetupSourceBlock,
  type SetupSourceEntry,
  type TreatmentSetupDraftPatch,
} from "./treatment-setup-snapshot";
import { legacySideToLaterality } from "./block-areas";
import { ELECTROLYSIS_MODES } from "@/lib/constants";
import type { WholeSessionCopyDraftInput } from "./whole-session-copy-normalize";

const COPYABLE_MODES = new Set(ELECTROLYSIS_MODES.map((m) => m.value));

export type CopySourceArea = { area: string; laterality: string };

export type CopySourceProbe = {
  probe_brand: string | null;
  probe_material: string | null;
  probe_piece_type: string | null;
  probe_shank: string | null;
  probe_size_value: number | null;
  probe_length: string | null;
  probe_label: string | null;
};

export type CopySourceBlock = {
  blockId: string;
  primary_area: string | null;
  side: string | null;
  custom_area_detail: string | null;
  block: SetupSourceBlock;
  probe: CopySourceProbe;
  firstEntry: SetupSourceEntry | null;
  areas: CopySourceArea[];
};

export type CopyAreaDraft = {
  key: string;
  primaryArea: string | null;
  side: string | null;
  customAreaDetail: string | null;
  areas: CopySourceArea[];
  setup: TreatmentSetupDraftPatch;
  probe: CopySourceProbe;
};

export function buildCopyDrafts(
  source: readonly CopySourceBlock[],
): CopyAreaDraft[] {
  const drafts: CopyAreaDraft[] = [];
  for (let i = 0; i < source.length; i++) {
    const b = source[i];
    let areas = b.areas.map((a) => ({ area: a.area, laterality: a.laterality }));
    if (areas.length === 0 && (b.primary_area ?? "").trim() !== "") {
      areas = [{ area: b.primary_area!.trim(), laterality: legacySideToLaterality(b.side) }];
    }
    if (areas.length === 0) continue;
    const setup = buildTreatmentSetupDraftPatch(
      b.block,
      firstLiveEntry(b.firstEntry ? [b.firstEntry] : []),
    );
    if (!COPYABLE_MODES.has(setup.mode as "thermo" | "galv" | "blend")) continue;
    drafts.push({
      key: b.blockId || String(i),
      primaryArea: b.primary_area,
      side: b.side,
      customAreaDetail: b.custom_area_detail,
      areas,
      setup,
      probe: b.probe,
    });
  }
  return drafts;
}

export function draftToCopyInput(d: CopyAreaDraft): WholeSessionCopyDraftInput {
  const s = d.setup;
  return {
    areas: d.areas
      .filter((a) => (a.area ?? "").trim() !== "")
      .map((a) => ({ area: a.area, laterality: a.laterality })),
    customAreaDetail: d.customAreaDetail,
    setup: {
      mode: s.mode,
      apilusModality: s.apilusModality,
      energyLevel: s.energyLevel,
      probeKey: s.probeKey,
      machineFrequency: s.machineFrequency,
      thermolysisIntensityPercent: s.thermolysisIntensityPercent,
      thermolysisDurationSeconds: s.thermolysisDurationSeconds,
      galvanicMa: s.galvanicMa,
      galvanicDurationSeconds: s.galvanicDurationSeconds,
      unitsOfLye: s.unitsOfLye,
      pulseCount: s.pulseCount,
      pulseDelay: s.pulseDelay,
    },
  };
}
