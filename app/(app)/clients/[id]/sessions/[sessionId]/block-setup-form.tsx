"use client";

import { hairsTreatedApplies } from "@/lib/machines/hairs-field";
import { isLegacyArea } from "@/lib/machines/legacy-machine";
import { MULTIPLEX_CONVERT_UNKNOWN } from "@/lib/machines/multiplex-convert";
import { convertAreaToMultiplexAction } from "./convert-multiplex-actions";
import { EMPTY_BLOCK_DRAFT as EMPTY, type BlockDraft as Draft } from "@/lib/sessions/block-draft";
import { applyReusedSettings, blockSettingsEntered, reuseSourceName, sourcesForSavedBlock, type ReuseSource } from "@/lib/sessions/reuse-settings";
import { LAST_OTHER_MACHINE, NO_OTHER_BLOCK, NO_VISIT_BLOCKS, OTHER_MACHINE, ReuseActions, SAVED_MACHINE_SETTINGS, type ReuseOffer, type ReuseRequest } from "./reuse-actions";
import type { PreviousVisitProbe } from "@/lib/sessions/previous-visit-probe";
import { Fragment, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, useTransition, type RefObject } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SaveStatus } from "@/components/sessions/save-status";
import type { SaveState } from "@/lib/sessions/save-state";
import { useHeldBlockVersion } from "@/lib/sessions/use-held-block-version";
import { leaveDialogCopy } from "@/lib/sessions/leave-dialog-copy";
import { useUnsavedGuard } from "@/lib/sessions/use-unsaved-guard";
import { usePressGuard } from "@/components/use-press-guard";
import {
  ELECTROLYSIS_MODES,
  MACHINE_FREQUENCIES,
  PULSE_COUNT_DEFAULT,
  PULSE_COUNT_MAX,
  PULSE_COUNT_MIN,
  PULSE_DELAY_DEFAULT,
  PULSE_DELAY_MIN,
  PULSE_DELAY_MAX,
  apilusModalityLabel,
} from "@/lib/constants";
import { resolveProbeLotSuggestion, type ProbeLotSuggestions } from "@/lib/record-keeping/probe-lot-suggestion";
import { ProbeLotSelect } from "@/components/probe-lot-select";
import { ProbeReselectNotice } from "@/components/probe-reselect-notice";
import {
  probeReselectDraftPatch,
  reselectOpensNewEntry,
  resolveProbeReselect,
  type ProbeReselect,
} from "@/lib/record-keeping/probe-reselect";
import { useChartRailSend } from "./chart-rail";
import {
  activeProbeLotOptionsForProbe,
  probeLotOptionsForProbe,
  type ProbeLotOption,
} from "@/lib/record-keeping/probe-lot-inventory";
import {
  probeLotDraftPatch,
  probeLotSourceMessage,
  resolveProbeLotAutofill,
  type ProbeLotAutofillResult,
} from "@/lib/record-keeping/probe-lot-autofill";
import type { SessionBlockWithEntries } from "@/lib/supabase/queries";
import {
  buildTreatmentSetupDraftPatch,
  firstLiveEntry,
} from "@/lib/sessions/treatment-setup-snapshot";
import type {
  ApilusModality,
  ElectrolysisEntry,
  ElectrolysisMode,
  MachineFrequency,
  SessionBlock,
  SessionMode,
} from "@/lib/types/database";
import {
  isChipSelected,
  toggleFindingChip,
  normalizeChips,
  recordedFindings,
  mergeReactionIntoChips,
  MERGED_OBSERVATION_CHIPS,
  findingRows,
  observationChipGroups,
} from "@/lib/observation-chips";
import { SelectedObservations } from "@/components/selected-observations";
import { ReadingName } from "./reading-name";
import {
  NUMBING_OPTIONS,
  TOLERANCE_OPTIONS,
  isReactionType,
  reactionTypeLabel,
  type ReactionType,
} from "@/lib/sessions/clinical-response";
import {
  OBSERVATIONS_RESPONSE_HEADING,
  OBSERVATIONS_RESPONSE_HELPER,
  ADDITIONAL_NOTES_HEADING,
  ADDITIONAL_NOTES_HELPER,
} from "@/lib/sessions/charting-labels";
import { SESSION_BLOCK_SIDE_OPTIONS } from "@/lib/sessions/side-labels";
import {
  readAreaOperationIdAtMount,
  settledAreaOperationHref,
  clearAreaOperationParamIfOwned,
  syncAreaOperationParam,
} from "@/lib/machines/area-operation";
import { useBlockDraft } from "@/lib/sessions/use-block-draft";
import { draftNeedsNoteReview, draftStillCurrent, editDraftBase, type SavedArea } from "@/lib/sessions/block-draft-store";
import { KeptBlockDraft } from "@/components/kept-block-draft";
import { KeptReadingsContext, type KeptReadingsApi, type OpenReadings } from "@/components/machines/kept-readings";
import type { KeptReadingsFit } from "@/lib/machines/kept-readings";
import { AreaPicker } from "@/components/area-picker";
import type { ParkedSettingDraft } from "@/components/machines/machine-setting-draft";
import { isCanonicalTreatmentArea } from "@/lib/sessions/area-validation";
import { BodyMapAreaPicker } from "@/components/body-map-area-picker";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import { formatAreaLabel, resolveBlockAreas, type BlockArea } from "@/lib/sessions/block-areas";
import { useRetainedState } from "@/components/charting-state-provider";
import { NewViewHint, NewViewStep, useChartingView } from "@/components/charting-view-context"
import { useReportVisitDraft, visitMachineLine } from "@/components/charting-visit-draft";
import { useRegisterVisitSaver, type SaveOutcome } from "@/components/charting-visit-save";
import { DraftRegistryProvider, useDraftRegistryState, useReportDraft } from "@/components/machines/draft-registry";
import { MachineFirstSetupConnected } from "@/components/machines/machine-first-setup-connected";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { displayArea } from "@/lib/sessions/display-area";
import { ProbePicker } from "@/components/probe-picker";
import { READING_INPUT_CLS } from "@/lib/sessions/charting-input-styles";
import { selectableApilusModalities } from "@/lib/machines/apilus-modality-options";
import { resolveModeSections } from "@/lib/sessions/mode-sections";
import {
  INITIAL_SAVE_ALREADY_SAVED,
  INITIAL_SAVE_RESUME_NEEDS_SETTINGS,
  INITIAL_SAVE_RESUME_UNKNOWN,
  RESUME_RECONSTRUCT_CONFIRM,
  RESUME_RECONSTRUCT_NOTICE,
  RESUME_CHOICE_NEW,
  RESUME_CHOICE_PROMPT,
  RESUME_CHOICE_RESUME,
  INITIAL_SAVE_UNRESOLVED,
  prepareHandoff,
  copyPatchForMachine,
  copySourceMatchesMachine,
  machineDraftHasEntries,
  autoSelectHeld,
  type PendingSetupIdentity,
  type ReusedMachineSetup,
} from "@/lib/machines/pending-setup";
import {
  lookupAreaCreateClaimAction,
  type AreaCreateClaimLookup,
} from "./machine-setup-actions";
import type { GroupSubmission } from "@/lib/machines/setting-groups";
import {
  MULTIPLEX_LOAD_FAILED_MESSAGE,
  MULTIPLEX_LOAD_INITIAL,
  MULTIPLEX_LOADING_MESSAGE,
  multiplexLoadStep,
  multiplexSaveGate,
} from "@/lib/machines/multiplex-load";
import {
  createTreatmentAreaWithEntryAction,
  updateTreatmentAreaWithEntryAction,
} from "./block-actions";
import { SectionLabel } from "@/components/ui/section-label";

export function blockNothingToSave(s: { dirty: boolean; identityDirty: boolean; error: string | null; saveUnresolved: boolean }): boolean {
  return !s.dirty && !s.identityDirty && s.error === null && !s.saveUnresolved;
}

export function leaveGuardArmed(dirty: boolean, saveConfirmed: boolean): boolean {
  return dirty && !saveConfirmed;
}

const READINGS_NOT_SAVED = "This area has typed machine settings that are not saved. Press Save these settings, or clear the fields, then save the block.";
const EMPTY_BLOCK = "Choose an area first. Nothing is recorded in this block yet.";
const EMPTY_NEXT_BLOCK = "The last block is saved. Choose an area for this one first.";

const NUMBING_SHORT = { "": "Not recorded", none: "None", used: "Used" } as const;
const MULTIPLEX_MODALITY = "Multiplex";

const KEPT_DRAFT_UNDECIDED = "This area has unsaved text from earlier. Restore or discard it at the top of the area, then save.";

const EDIT_SAVE_UNCONFIRMED =
  "The connection failed, so whether your changes were saved is not known. Your edits are still here: press Save to try again, or reload the page to see what is saved.";

const PRIMARY_AREA_MAX = 60;
const CUSTOM_AREA_DETAIL_MAX = 60;
const MINUTES_MAX = 1440;
const CREATE_REFUSED_AFTER_LOST_ANSWER =
  "This area may already be saved. Reload the page to see it before saving again.";

function parseOptionalNumber(
  raw: string,
  opts: { int?: boolean; min?: number; max?: number; label: string },
): { ok: true; value: number | null } | { ok: false; error: string } {
  const s = raw.trim();
  if (s === "") return { ok: true, value: null };
  const n = opts.int ? parseInt(s, 10) : Number(s);
  if (!Number.isFinite(n)) {
    return { ok: false, error: `${opts.label} must be a number.` };
  }
  if (opts.min != null && n < opts.min) {
    return { ok: false, error: `${opts.label} must be ${opts.min} or more.` };
  }
  if (opts.max != null && n > opts.max) {
    return { ok: false, error: `${opts.label} must be ${opts.max} or less.` };
  }
  return { ok: true, value: n };
}

const SIDE_OPTIONS = SESSION_BLOCK_SIDE_OPTIONS;

type Props = {
  priorProbe?: PreviousVisitProbe | null;
  sessionId: string;
  clientId: string;
  previousBlock: SessionBlockWithEntries | null;
  savedBlocks?: SessionBlockWithEntries[];
  copyFrom?: SessionBlockWithEntries | null;
  copyFromSetup?: { readings: readonly RecordedReading[]; unavailable: boolean; unitName: string | null };
  block?: SessionBlock | null;
  firstEntry?: ElectrolysisEntry | null;
  livePassIds?: string[];
  defaultPrimaryArea?: string | null;
  defaultMachineFrequency?: string | null;
  multiplexOffer?: { deviceId: string } | null;
  openMachineForNewArea?: boolean;
  soleMachine?: string | null;
  multiplexConvertOffer?: { deviceId: string } | null;
  probeLotSuggestions?: ProbeLotSuggestions;
  probeLotInventory?: ProbeLotOption[];
  initialAreas?: BlockArea[];
  onCancel: () => void;
  onSavedAddAnother?: () => void;
  openedAfterSave?: boolean;
  retainKey?: string;
  reselect?: boolean;
  reuseFrom?: ReuseSource | null;
  reuseOffer?: ReuseOffer | null;
  newAreaOpen?: boolean;
  openForms?: OpenForms;
  copyLandingId?: string | null;
  draftScope?: string | null;
  nativeReadings?: NativeReadingsByBlock;
};
export type OpenForm = { close: () => boolean; take: (source: ReuseSource) => boolean };
export type OpenForms = RefObject<Set<OpenForm>>;

type AppliedReuse = {
  seq: number;
  name: string | null;
  kind: "none" | "legacy" | "native";
  machine: ReusedMachineSetup;
  reselected: ProbeReselect | null;
  settingsUnavailable: boolean;
};
type LegacySettings = Pick<Draft, "mode" | "apilusModality" | "energyLevel" | "machineFrequency" | "thermolysisIntensityPercent" | "thermolysisDurationSeconds" | "galvanicMa" | "galvanicDurationSeconds" | "unitsOfLye" | "pulseCount" | "pulseDelay">;
const legacySettingsOf = (d: Draft): LegacySettings => ({
  mode: d.mode, apilusModality: d.apilusModality, energyLevel: d.energyLevel, machineFrequency: d.machineFrequency,
  thermolysisIntensityPercent: d.thermolysisIntensityPercent, thermolysisDurationSeconds: d.thermolysisDurationSeconds,
  galvanicMa: d.galvanicMa, galvanicDurationSeconds: d.galvanicDurationSeconds, unitsOfLye: d.unitsOfLye,
  pulseCount: d.pulseCount, pulseDelay: d.pulseDelay,
});
const appliedReuse = (source: ReuseSource, seq: number): AppliedReuse => ({
  seq, name: reuseSourceName(source), kind: source.kind, machine: source.machine, reselected: null, settingsUnavailable: source.unavailable,
});
function reuseNote(source: ReuseSource) {
  const message = source.machine.requiresEntry
    ? `Readings from ${reuseSourceName(source)} could not be copied. Enter the readings again`
    : `Settings copied from ${reuseSourceName(source)}. Check the readings`;
  return `${message}${source.settings.probeKey ? " and choose the probe lot in use" : ""}. Not saved yet.`;
}

// Constraint: a refresh can replace the first pass without changing the block version under a draft.
function samePass(opened: ElectrolysisEntry | null, current: ElectrolysisEntry | null): boolean {
  if (opened === current) return true;
  if (!opened || !current) return false;
  const keys = Object.keys(opened) as (keyof ElectrolysisEntry)[];
  return keys.length === Object.keys(current).length && keys.every((key) => {
    const a = opened[key];
    const b = current[key];
    return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));
  });
}

function initialDraft(
  block: SessionBlock | null | undefined,
  firstEntry: ElectrolysisEntry | null | undefined,
  defaultPrimaryArea: string | null | undefined,
  defaultMachineFrequency?: string | null,
  initialAreas?: BlockArea[],
): Draft {
  if (!block) {
    const seed = defaultPrimaryArea?.trim() || "";
    return {
      ...EMPTY,
      primaryArea: seed,
      areas: seed ? [{ area: seed, laterality: "not_applicable" }] : [],
      machineFrequency: defaultMachineFrequency?.trim() || "",
    };
  }
  const hydrated = (() => {
    const r = recordedFindings(firstEntry?.observation_chips, firstEntry?.comments);
    return { chips: r.chips, freeText: r.note };
  })();
  return {
    mode: block.mode ?? "",
    apilusModality: block.apilus_modality ?? "",
    energyLevel: block.energy_level != null ? String(block.energy_level) : "",
    probeKey: block.probe_key ?? "",
    probeLotNumber: block.probe_lot_number ?? "",
    machineFrequency: block.machine_frequency ?? "",
    minutes:
      block.minutes_performed != null ? String(block.minutes_performed) : "",
    areas: resolveBlockAreas(initialAreas ?? [], {
      primary_area: block.primary_area,
      side: block.side,
    }),
    primaryArea: block.primary_area ?? "",
    side: block.side ?? "",
    customAreaDetail: block.custom_area_detail ?? "",
    thermolysisIntensityPercent:
      firstEntry?.thermolysis_intensity_percent != null
        ? String(firstEntry.thermolysis_intensity_percent)
        : "",
    thermolysisDurationSeconds:
      firstEntry?.thermolysis_duration_seconds != null
        ? String(firstEntry.thermolysis_duration_seconds)
        : "",
    galvanicMa:
      firstEntry?.galvanic_ma != null ? String(firstEntry.galvanic_ma) : "",
    galvanicDurationSeconds:
      firstEntry?.galvanic_duration_seconds != null
        ? String(firstEntry.galvanic_duration_seconds)
        : "",
    unitsOfLye:
      firstEntry?.units_of_lye != null ? String(firstEntry.units_of_lye) : "",
    pulseCount:
      firstEntry?.pulse_count != null
        ? String(firstEntry.pulse_count)
        : String(PULSE_COUNT_DEFAULT),
    pulseDelay:
      firstEntry?.pulse_delay_seconds != null
        ? String(firstEntry.pulse_delay_seconds)
        : String(PULSE_DELAY_DEFAULT),
    hairsTreated:
      firstEntry?.hairs_treated != null
        ? String(firstEntry.hairs_treated)
        : "",
    comments: hydrated.freeText,
    observationChips: mergeReactionIntoChips(hydrated.chips, block.reaction_type),
    toleranceRating:
      block.tolerance_rating != null ? String(block.tolerance_rating) : "",
    reactionType: block.reaction_type ?? "",
    reactionNotes: block.reaction_notes ?? "",
    cautionForNextSession: block.caution_for_next_session ?? false,
    cautionNote: block.caution_note ?? "",
    numbingStatus: block.numbing_status ?? "",
    numbingNotes: block.numbing_notes ?? "",
    probeLotConfirmed: block.probe_lot_confirmed ?? false,
    probeInventoryItemId: block.probe_inventory_item_id ?? null,
  };
}

// Constraint: A skin response can be shown as selected without being an entry observation.
function findingsToSave(draft: Draft, opened: Draft, entry: ElectrolysisEntry | null | undefined) {
  if (!entry && !opened.reactionType) return { comments: draft.comments, observationChips: draft.observationChips };
  const existing = normalizeChips(entry?.observation_chips);
  const changed = draft.observationChips.length !== opened.observationChips.length
    || opened.observationChips.some((c) => !isChipSelected(draft.observationChips, c));
  return {
    comments: draft.comments,
    observationChips: changed
      ? draft.observationChips.filter((c) => !isChipSelected(opened.observationChips, c) || isChipSelected(existing, c))
      : entry?.observation_chips ?? [],
  };
}

export type NativeReadingsByBlock = Record<string, { readings: RecordedReading[]; unavailable: boolean }>;

const recordedOf = (blockId: string, native: NativeReadingsByBlock = {}) =>
  native[blockId]?.unavailable ? undefined : (native[blockId]?.readings ?? []);

export function savedAreaOf(b: SessionBlockWithEntries, native?: NativeReadingsByBlock, editing = false): SavedArea {
  const areas = resolveBlockAreas(b.structured_areas ?? [], { primary_area: b.primary_area, side: b.side });
  const first = firstLiveEntry(b.electrolysis_entries);
  return {
    ...(editing ? { version: b.updated_at ?? "", firstPassId: first ? first.id || "" : null } : { version: b.id }),
    fields: initialDraft(b, first, null, null, areas),
    recorded: recordedOf(b.id, native),
  };
}

type LotStatus = ProbeLotAutofillResult["kind"] | "manual" | "copied" | null;

export function BlockSetupForm({
  sessionId,
  clientId,
  previousBlock,
  savedBlocks,
  block,
  firstEntry,
  livePassIds,
  defaultPrimaryArea,
  defaultMachineFrequency,
  multiplexOffer = null,
  openMachineForNewArea = false,
  soleMachine = null,
  multiplexConvertOffer = null,
  priorProbe,
  probeLotSuggestions = { byKey: {}, byLabel: {} },
  probeLotInventory = [],
  initialAreas,
  onCancel,
  onSavedAddAnother,
  openedAfterSave = false,
  retainKey,
  copyFrom = null,
  copyFromSetup,
  reselect = false,
  reuseFrom = null,
  reuseOffer = null,
  newAreaOpen = false,
  openForms,
  copyLandingId = null,
  draftScope = null,
  nativeReadings,
}: Props) {
  const isEdit = !!block;
  const isNewView = useChartingView() === "new";
  const [reselection] = useState(() => {
    if (block || !copyFrom || !reselect) return null;
    const linkable = new Set(activeProbeLotOptionsForProbe(probeLotInventory ?? [], copyFrom.probe_key ?? "").map((o) => o.id));
    const copied = buildTreatmentSetupDraftPatch(copyFrom, firstLiveEntry(copyFrom.electrolysis_entries), linkable);
    const reselected = resolveProbeReselect({
      probeKey: copyFrom.probe_key ?? "",
      inventoryItemId: copyFrom.probe_inventory_item_id ?? null,
      lotNumber: copyFrom.probe_lot_number ?? "",
      inventory: probeLotInventory ?? [],
      suggestion: null,
    });
    const sameArea = {
      primaryArea: copyFrom.primary_area ?? "",
      side: copyFrom.side ?? "",
      customAreaDetail: copyFrom.custom_area_detail ?? "",
      areas: resolveBlockAreas(copyFrom.structured_areas ?? [], { primary_area: copyFrom.primary_area, side: copyFrom.side }),
    };
    const name = copyFrom.primary_area?.trim() || copyFrom.block_name?.trim() || null;
    const deviceId = copyFrom.studio_machine_id ?? null;
    const profileId = copyFrom.machine_profile_id ?? null;
    const kind = deviceId ? "native" as const : profileId ? "legacy" as const : "none" as const;
    const machine: ReusedMachineSetup = {
      identity: deviceId || profileId ? { deviceId, profileId, modeKey: copyFrom.machine_mode_key ?? null } : null,
      readings: copyFromSetup?.readings ?? [],
      unitName: copyFromSetup?.unitName ?? null,
    };
    const patch = { ...copied, ...probeReselectDraftPatch(reselected) };
    return {
      draft: { ...sameArea, ...copyPatchForMachine(kind, patch) },
      applied: { seq: 1, name: name ? displayArea(name) : null, kind, machine, reselected, settingsUnavailable: copyFromSetup?.unavailable ?? false } satisfies AppliedReuse,
    };
  });
  const [reuse, setReuse] = useState<AppliedReuse | null>(() => reselection?.applied ?? (!block && reuseFrom ? appliedReuse(reuseFrom, 1) : null));
  const [draft, setDraftRaw] = useRetainedState<Draft>(retainKey ? `${retainKey}:draft` : null, () => {
    const base = initialDraft(block, firstEntry, defaultPrimaryArea, defaultMachineFrequency, initialAreas);
    if (reselection) return { ...base, ...reselection.draft };
    return !block && reuseFrom ? applyReusedSettings(base, reuseFrom.settings) : base;
  });
  const [machineKind, setMachineKind] = useRetainedState<"none" | "legacy" | "native">(
    retainKey ? `${retainKey}:machineKind` : null,
    reuse?.kind ?? (block?.studio_machine_id ? "native" : block?.machine_profile_id ? "legacy" : "none"),
  );
  const identityDraftRef = useRef<{
    deviceId: string | null;
    modeKey: string | null;
    profileId: string | null;
  } | null>(null);
  const draftRegistry = useDraftRegistryState();
  const [identityPicked, setIdentityDirty] = useState(false);
  const [labelOnlyOpen, setLabelOnlyOpen] = useState(false);
  // Constraint: MultiPlex chosen by the saved label alone is not a change the practitioner made.
  const identityDirty = identityPicked && !labelOnlyOpen;
  const [draftDeviceId, setDraftDeviceId] = useState<string | null>(null);
  const [draftMachineSelected, setDraftMachineSelected] = useState(false);
  useReportDraft({ draft: identityDirty, unresolved: false }, draftRegistry.api);
  const legacyDataLocked = Boolean(
    block &&
      (block.mode ||
        block.apilus_modality ||
        block.energy_level != null ||
        block.machine_frequency ||
        firstEntry?.thermolysis_intensity_percent != null ||
        firstEntry?.thermolysis_duration_seconds != null ||
        firstEntry?.galvanic_ma != null ||
        firstEntry?.galvanic_duration_seconds != null ||
        firstEntry?.units_of_lye != null ||
        firstEntry?.intensity != null ||
        firstEntry?.duration_seconds != null ||
        firstEntry?.galvanic_intensity_percent != null),
  );
  const [multiplexState, dispatchMultiplex] = useReducer(multiplexLoadStep, MULTIPLEX_LOAD_INITIAL);
  const multiplexStateRef = useRef(multiplexState);
  multiplexStateRef.current = multiplexState;
  const legacyArea = Boolean(block && isLegacyArea(block));
  const legacyConvertible = legacyArea && (multiplexConvertOffer !== null || multiplexState.want);
  const convertEligible = legacyConvertible && multiplexState.phase !== "off";
  const createLike = !block || convertEligible;
  const [convertEntered, setConvertEntered] = useState(false);
  const convertParkStore = useRef(new Map<string, ParkedSettingDraft>());
  useEffect(() => {
    if (convertEligible) setConvertEntered(true);
  }, [convertEligible]);
  const [retainedBaseline, setRetainedBaseline] = useRetainedState<string | null>(
    retainKey ? `${retainKey}:baseline` : null,
    null,
  );
  const initialDraftJson = useRef<string | null>(retainedBaseline);
  const openedDraftJson = useRef<string | null>(null);
  const setDraftRef = useRef<(u: (d: Draft) => Draft) => void>(() => undefined);
  const parkedLegacyRef = useRef<LegacySettings | null>(null);
  const onKindChange = useCallback(
    (kind: "none" | "legacy" | "native") => {
      if (kind === "native" && legacyDataLocked && !convertEligible) return;
      setMachineKind(kind);
      if (kind !== "native" && parkedLegacyRef.current) {
        const back = parkedLegacyRef.current;
        parkedLegacyRef.current = null;
        setDraftRef.current((d) => ({ ...d, ...back }));
      }
      if (kind === "native") {
        const cleared = (d: Draft): Draft => ({
          ...d,
          mode: "",
          apilusModality: "",
          energyLevel: "",
          machineFrequency: "",
          thermolysisIntensityPercent: "",
          thermolysisDurationSeconds: "",
          galvanicMa: "",
          galvanicDurationSeconds: "",
          unitsOfLye: "",
          pulseCount: String(PULSE_COUNT_DEFAULT),
          pulseDelay: String(PULSE_DELAY_DEFAULT),
        });
        setDraftRef.current((d) => {
          if (d.mode !== "" || d.machineFrequency !== "" || d.energyLevel !== "" || d.thermolysisIntensityPercent !== "" || d.thermolysisDurationSeconds !== "" || d.galvanicMa !== "" || d.galvanicDurationSeconds !== "" || d.unitsOfLye !== "" || d.apilusModality !== "") {
            parkedLegacyRef.current = {
              mode: d.mode, apilusModality: d.apilusModality, energyLevel: d.energyLevel, machineFrequency: d.machineFrequency,
              thermolysisIntensityPercent: d.thermolysisIntensityPercent, thermolysisDurationSeconds: d.thermolysisDurationSeconds,
              galvanicMa: d.galvanicMa, galvanicDurationSeconds: d.galvanicDurationSeconds, unitsOfLye: d.unitsOfLye,
              pulseCount: d.pulseCount, pulseDelay: d.pulseDelay,
            };
          }
          return cleared(d);
        });
        if (initialDraftJson.current !== null) {
          initialDraftJson.current = JSON.stringify(cleared(JSON.parse(initialDraftJson.current) as Draft));
          setRetainedBaseline(initialDraftJson.current);
        }
      }
    },
    [legacyDataLocked, convertEligible, setRetainedBaseline, setMachineKind],
  );
  const onIdentityDraft = useCallback(
    (
      choice: {
        deviceId: string | null;
        modeKey: string | null;
        profileId: string | null;
      } | null,
      explicit: boolean,
    ) => {
      if (createAttemptRef.current !== null) return;
      identityDraftRef.current = choice;
      setDraftDeviceId(choice?.deviceId ?? null);
      setDraftMachineSelected(choice !== null);
      if (explicit) setIdentityDirty(choice !== null);
    },
    [],
  );
  const [readingsHost, setReadingsHost] = useState<HTMLDivElement | null>(null);
  const [modeHost, setModeHost] = useState<HTMLDivElement | null>(null);
  const [multiplexRoute, setMultiplexRoute] = useState<{ deviceId: string } | null>(multiplexOffer ?? (legacyConvertible ? multiplexConvertOffer : null));
  const multiplexRequest = useMemo(
    () => (multiplexState.seq > 0 ? { seq: multiplexState.seq, want: multiplexState.want } : null),
    [multiplexState.seq, multiplexState.want],
  );
  const multiplexLoad: "loading" | "failed" | null =
    multiplexSaveGate(multiplexState) === "held" ? "loading" : multiplexSaveGate(multiplexState) === "refused" ? "failed" : null;
  const multiplexLoadToken = multiplexState.phase === "loading" ? multiplexState.seq : null;
  const [visitNoticeSeq, setVisitNoticeSeq] = useState<number | null>(null);
  const multiplexNotice =
    visitNoticeSeq !== null && visitNoticeSeq === multiplexState.seq
      ? multiplexState.phase === "loading"
        ? MULTIPLEX_LOADING_MESSAGE
        : multiplexState.phase === "failed"
          ? MULTIPLEX_LOAD_FAILED_MESSAGE
          : null
      : null;
  const multiplexPanelPresentRef = useRef(true);
  const onMultiplexPanelPresence = useCallback((present: boolean) => {
    multiplexPanelPresentRef.current = present;
    if (present) return;
    queueMicrotask(() => {
      const st = multiplexStateRef.current;
      if (!multiplexPanelPresentRef.current && st.phase === "loading") dispatchMultiplex({ t: "panelGone", token: st.seq });
    });
  }, []);
  const [writtenDeviceId, setWrittenDeviceId] = useState<string | null | undefined>(undefined);
  const savedDeviceId = writtenDeviceId !== undefined ? writtenDeviceId : (block?.studio_machine_id ?? null);
  const multiplexSaved = Boolean(savedDeviceId && multiplexRoute && savedDeviceId === multiplexRoute.deviceId);
  const multiplexSelected =
    multiplexSaved || (createLike && machineKind === "native" && multiplexRoute !== null && draftDeviceId === multiplexRoute.deviceId);
  const multiplexOffered =
    multiplexSaved || (multiplexRoute !== null && (!legacyDataLocked || convertEligible) && createLike && (machineKind === "legacy" || machineKind === "none" || multiplexSelected));
  const showModeControl = machineKind !== "native" || multiplexSelected;
  const labelOnlyAutoSelected = useRef(false);
  useEffect(() => {
    if (labelOnlyAutoSelected.current || !legacyConvertible || multiplexRoute === null || multiplexSelected) return;
    if (block?.apilus_modality !== MULTIPLEX_MODALITY) return;
    labelOnlyAutoSelected.current = true;
    setLabelOnlyOpen(true);
    dispatchMultiplex({ t: "select" });
  }, [legacyConvertible, multiplexRoute, multiplexSelected, block?.apilus_modality]);
  const showLegacyFields = machineKind !== "native";
  const [lotOwnerProbeKey, setLotOwnerProbeKey] = useState<string>(
    () => draft.probeKey,
  );
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [replacementToken, setReplacementToken] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const [resumedSaveKey] = useState<string | null>(() =>
    isEdit ? null : readAreaOperationIdAtMount(searchParams),
  );

  const [saveUnresolved, setSaveUnresolved] = useState(false);

  const [resume, setResume] = useState<
    | { state: "idle" }
    | { state: "checking" }
    | { state: "saved"; blockId: string }
    | { state: "absent" }
    | { state: "unknown" }
  >(() => (resumedSaveKey === null ? { state: "idle" } : { state: "checking" }));

  const [resumeChoice, setResumeChoice] = useState<null | "resume" | "new">(
    null,
  );
  const resumeUnsettled =
    resume.state === "absent" || resume.state === "unknown";
  const resumeChoicePending = resumeUnsettled && resumeChoice === null;

  const resumeOwnsKey =
    resume.state !== "idle" &&
    resume.state !== "saved" &&
    resumeChoice !== "new";

  const revisionUnresolved = draftRegistry.view.anyUnresolved;
  const [identityWritePending, setIdentityWritePending] = useState(false);

  const [pending, startTransition] = useTransition();
  const draftFrozen = pending || saveUnresolved;

  const closeForm = () => {
    kept.finish();
    if (!isEdit && !resumeOwnsKey) {
      clearAreaOperationParamIfOwned(resume.state === "saved" ? resumedSaveKey : pendingSaveKey);
    }
    onCancel();
  };

  const chooseResume = () => {
    setResumeChoice("resume");
    adoptResumedKey();
  };

  const chooseStartNew = () => {
    setResumeChoice("new");
    setPendingSaveKey(null);
  };

  const adoptResumedKey = () => {
    if (resumedSaveKey !== null) setPendingSaveKey(resumedSaveKey);
  };

  useEffect(() => {
    if (resumedSaveKey === null) return;
    let live = true;
    void (async () => {
      const res = await lookupAreaCreateClaimAction({
        clientId,
        sessionId,
        idempotencyKey: resumedSaveKey,
      }).catch(
        (): AreaCreateClaimLookup => ({
          ok: false,
          error: INITIAL_SAVE_RESUME_UNKNOWN,
        }),
      );
      if (!live) return;

      if (!res.ok) {
        adoptResumedKey();
        setResume({ state: "unknown" });
        setError(INITIAL_SAVE_RESUME_UNKNOWN);
        return;
      }
      if (res.found) {
        const settledHref = settledAreaOperationHref(resumedSaveKey);
        if (settledHref !== null) router.replace(settledHref, { scroll: false });
        parkedLegacyRef.current = null;
        setResume({ state: "saved", blockId: res.blockId });
        return;
      }
      adoptResumedKey();
      setResume({ state: "absent" });
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumedSaveKey, clientId, sessionId]);
  const setDraft: typeof setDraftRaw = (...args) => {
    if (draftFrozen) return;
    setDraftRaw(...args);
  };
  setDraftRef.current = setDraft as (u: (d: Draft) => Draft) => void;
  const [pendingSaveKey, setPendingSaveKeyRaw] = useState<string | null>(null);
  const bareCreateKeyRef = useRef<string | null>(null);
  const createAttemptRef = useRef<{
    identity: { deviceId: string | null; modeKey: string | null; profileId: string | null } | null;
    unresolved: boolean;
  } | null>(null);
  const setPendingSaveKey = (next: string | null) => {
    setPendingSaveKeyRaw(next);
    syncAreaOperationParam(next);
  };
  const [machineDraft, setMachineDraft] = useState<{
    groups: GroupSubmission[];
    blocking: string | null;
    identity: PendingSetupIdentity;
  } | null>(null);
  useEffect(() => {
    if (block && !convertEligible && machineDraft !== null) {
      setMachineDraft(null);
      identityDraftRef.current = null;
    }
  }, [block, convertEligible, machineDraft]);
  const wasConvertEligible = useRef(false);
  useEffect(() => {
    if (wasConvertEligible.current && !convertEligible && block && isLegacyArea(block)) setMachineKind(block.machine_profile_id ? "legacy" : "none");
    if (wasConvertEligible.current && !convertEligible && block) {
      onIdentityDraft(null, true);
      initialDraftJson.current = openedDraftJson.current;
    }
    wasConvertEligible.current = convertEligible;
  }, [convertEligible, block, setMachineKind, onIdentityDraft]);

  if (initialDraftJson.current === null) {
    initialDraftJson.current = JSON.stringify(draft);
  }
  openedDraftJson.current ??= initialDraftJson.current;
  useEffect(() => {
    if (retainKey && retainedBaseline === null && initialDraftJson.current !== null) {
      setRetainedBaseline(initialDraftJson.current);
    }
  }, [retainKey, retainedBaseline, setRetainedBaseline]);
  const createAttemptOpen = createLike && (pending || saveUnresolved);
  useReportDraft({ draft: createAttemptOpen, unresolved: false }, draftRegistry.api);
  const [heldVersion, setHeldVersion] = useHeldBlockVersion(block?.updated_at ?? null);
  const blockVersion = block ? heldVersion : null;
  const [openedPass] = useState(firstEntry ?? null);
  // Constraint: after a lost answer the new area may exist, so its text must not restore beside it.
  const savedAreaIds = useRef<string[]>([]);
  if (!saveUnresolved && !pending) savedAreaIds.current = (savedBlocks ?? []).map((b) => b.id);
  const savedAreas: SavedArea[] = block
    ? [{ version: block.updated_at ?? "", firstPassId: firstEntry ? firstEntry.id || "" : null,
      fields: initialDraft(block, firstEntry, null, null, initialAreas), recorded: recordedOf(block.id, nativeReadings) }]
    : (savedBlocks ?? []).map((b) => savedAreaOf(b, nativeReadings));
  const typed = JSON.stringify(draft) !== initialDraftJson.current;
  const dirty = reuse !== null || typed || draftRegistry.view.anyDraft;
  const readingsTyped = Boolean(block) && !convertEligible && draftRegistry.view.anyDraft;
  const [pressedReadings, setPressedReadings] = useState(false);
  if (pressedReadings && (!readingsTyped || draftRegistry.view.anyUnresolved)) setPressedReadings(false);
  const readingsNotice = pressedReadings && readingsTyped ? READINGS_NOT_SAVED : null;
  const [openReadings, setOpenReadings] = useState<OpenReadings | null>(null);
  const [readingsFit, setReadingsFit] = useState<KeptReadingsFit>("choose");
  const putBackReadings = useRef<KeptReadingsApi["putBack"]["current"]>(null);
  const kept = useBlockDraft({
    key: draftScope ? { scope: draftScope, clientId, sessionId, blockId: block?.id ?? null } : null,
    saved: savedAreas,
    base: block ? editDraftBase(blockVersion, openedPass ? openedPass.id || "" : null) : savedAreaIds.current,
    fields: draft,
    machineKind,
    typed: typed || reuse !== null,
    readings: openReadings,
  });
  const offeredReadings = kept.offer?.readings ?? null;
  const keptReadingsApi = useMemo<KeptReadingsApi>(
    () => ({ offer: offeredReadings, onFit: setReadingsFit, onOpenReadings: setOpenReadings, putBack: putBackReadings }),
    [offeredReadings],
  );
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const draftCurrent = kept.offer !== null && draftStillCurrent(kept.offer, savedAreas)
    && (!block || (blockVersion === block.updated_at && samePass(openedPass, firstEntry ?? null)));
  const reviewNote = kept.offer !== null && (draftNeedsNoteReview(kept.offer, firstEntry)
    || (!!block && kept.offer.noteFormat !== "literal"));
  function restoreKept(withReadings: boolean) {
    if (!kept.offer || !draftCurrent || reviewNote) return;
    const { fields, machineKind: keptKind, readings } = kept.offer;
    if (readings && withReadings && !putBackReadings.current?.(readings)) {
      setError("The machine or mode changed, so nothing was restored. Choose the machine and mode named above, then press Restore again.");
      return;
    }
    const putBack = Boolean(readings && withReadings);
    // Constraint: a draft kept under MultiPlex holds no Thermolysis settings, so the area's own stay.
    const keepsSettings = Boolean(block) && keptKind === "native";
    if (!keepsSettings) parkedLegacyRef.current = null;
    setDraft((d) => ({ ...d, ...fields, ...(keepsSettings ? legacySettingsOf(d) : {}) }));
    if (reuse && !putBack) {
      initialDraftJson.current = JSON.stringify(initialDraft(block, firstEntry, defaultPrimaryArea, defaultMachineFrequency, initialAreas));
      setReuse(null);
      clearMachineChoice("none");
    } else {
      if (reuse) setReuse({ ...reuse, reselected: null, settingsUnavailable: false });
      if (machineKind === "native" && keptKind !== "native") onKindChange("native");
    }
    setCopyMessage(null);
    setReselectResult(null);
    setReselectHint(null);
    setLotOwnerProbeKey(fields.probeKey);
    setLotStatus(null);
    setError(null);
    kept.settleOffer();
    const back = !readings || !withReadings ? "text is" : kept.offer.readingsOnly ? "machine readings are" : "text and machine readings are";
    const notice = readings && !withReadings
      ? "Your text is back and not saved yet. The machine readings were not put back."
      : `Your ${back} back and not saved yet. Check the machine and its readings before you save.`;
    setRestoredNotice(keepsSettings && legacyConvertible && !multiplexSelected ? `${notice} MultiPlex is not chosen. Choose it again to switch this area.` : notice);
  }
  function discardKept() {
    setError(null);
    kept.settleOffer();
  }
  const [chosenModel, setChosenModel] = useState<string | null>(null);
  useReportVisitDraft(`block:${block?.id ?? "new"}`, {
    machine: visitMachineLine(chosenModel, draft.machineFrequency),
    draftAreas: block ? [] : draft.areas.map(formatAreaLabel),
    unsaved: dirty || kept.offer !== null,
    attention: error !== null || readingsNotice !== null || kept.offer !== null,
    activity: `${JSON.stringify(draft)}|${chosenModel ?? ""}`,
  });
  const [leaveAttempt, setLeaveAttempt] = useState<{ proceed: () => void; dirtyCount: number; keptCount?: number; machineAgain?: boolean; discard?: boolean } | null>(null);
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  const onlyMachinePicked = identityDirty && !createAttemptOpen && !machineDraftHasEntries(machineDraft) && (!block || convertEligible);
  useUnsavedGuard(
    leaveGuardArmed(dirty, saveConfirmed),
    (proceed, dirtyCount, keptCount, machineAgain) => setLeaveAttempt({ proceed, dirtyCount, keptCount, machineAgain }),
    () => kept.isKept() && (!draftRegistry.view.anyDraft || onlyMachinePicked || openReadings !== null) && (identityDirty ? "without machine" : true),
  );
  const discardPress = usePressGuard(leaveAttempt?.discard ? "Discard" : "", false);
  const cancelForm = () => {
    if (isNewView && dirty) setLeaveAttempt({ proceed: closeForm, dirtyCount: 1, discard: true });
    else closeForm();
  };
  const draftNow = JSON.stringify(draft);
  const [stayedWith, setStayedWith] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const closeIfUnchanged = useRef<() => boolean>(() => true);
  const takeFromCard = useRef<(source: ReuseSource) => boolean>(() => false);
  useEffect(() => {
    closeIfUnchanged.current = () => {
      if (!dirty && !pending && !saveUnresolved && !revisionUnresolved && resume.state !== "checking") {
        closeForm();
        return true;
      }
      setStayedWith(draftNow);
      formRef.current?.scrollIntoView({ block: "start" });
      return false;
    };
  });
  useEffect(() => {
    const forms = openForms?.current;
    const form: OpenForm = { close: () => closeIfUnchanged.current(), take: (source) => takeFromCard.current(source) };
    forms?.add(form);
    return () => void forms?.delete(form);
  }, [openForms]);

  const hasSettingsToSend =
    machineDraft !== null && machineDraft.groups.length > 0;

  const resumedNeedsSettings =
    resumeUnsettled && resumeChoice === "resume" && !hasSettingsToSend;

  const [resumedReconstructed, setResumedReconstructed] = useState(false);
  const resumedUnconfirmed =
    resumeUnsettled && resumeChoice === "resume" && !resumedReconstructed;

  const onConversionDraftChanged = (next: Parameters<typeof setMachineDraft>[0]) => {
    setMachineDraft(next);
  };

  const onSettingDraftChanged = (
    next: {
      groups: GroupSubmission[];
      blocking: string | null;
      identity: PendingSetupIdentity;
    } | null,
  ) => {
    setMachineDraft(next);
    if (!saveUnresolved && !resumeOwnsKey) setPendingSaveKey(null);
  };

  const machineSetupForSave = () => {
    const chosen = machineDraft;
    if (!chosen || chosen.groups.length === 0) return null;
    const identity = chosen.identity;
    const key = pendingSaveKey ?? crypto.randomUUID();
    if (key !== pendingSaveKey) setPendingSaveKey(key);
    const pending = prepareHandoff(identity, chosen.groups, () => key);
    if (!pending) return null;
    return {
      machineId: identity.deviceId,
      modeKey: identity.modeKey,
      idempotencyKey: pending.idempotencyKey,
      groups: pending.groups,
    };
  };
  const [copyMessage, setCopyMessage] = useState<string | null>(() =>
    reuse?.reselected
      ? `New probe entry for ${reuse.name ?? "this area"}. The earlier entry is kept. Save to record it.`
      : !block && reuseFrom ? reuseNote(reuseFrom) : null,
  );
  const [reselectResult, setReselectResult] = useState<ProbeReselect | null>(() => reuse?.reselected ?? null);
  const [reselectHint, setReselectHint] = useState<string | null>(null);
  const railSend = useChartRailSend();
  const numbingNotesHelpId = useId();

  const [lotStatus, setLotStatus] = useState<LotStatus>(() =>
    reuse?.reselected ? (reuse.reselected.kind === "manual" ? "manual" : null) :
    reuse ? null :
    (block?.probe_lot_number ?? "").trim() !== "" &&
    (block?.probe_inventory_item_id ?? null) == null
      ? "manual"
      : null,
  );

  const probeOptions = useMemo(
    () => probeLotOptionsForProbe(probeLotInventory, draft.probeKey),
    [probeLotInventory, draft.probeKey],
  );

  const manualLotSelection = isNewView && !isEdit && !reuse?.reselected;
  useEffect(() => {
    if (draftFrozen || draft.probeKey === lotOwnerProbeKey) return;
    const result = manualLotSelection
      ? { kind: "none" } as const
      : resolveProbeLotAutofill({
          probeKey: draft.probeKey,
          inventory: probeLotInventory,
          suggestions: probeLotSuggestions,
        });
    setLotOwnerProbeKey(draft.probeKey);
    setLotStatus(result.kind);
    const patch = probeLotDraftPatch(result);
    setDraftRef.current((d) => ({ ...d, ...patch }));
  }, [draft.probeKey, draftFrozen, lotOwnerProbeKey, manualLotSelection, probeLotInventory, probeLotSuggestions]);

  const lotSourceMessage =
    lotStatus == null || lotStatus === "manual"
      ? null
      : lotStatus === "copied"
        ?
          "Copied with these settings: confirm the lot/batch on the package."
        : probeLotSourceMessage(lotStatus);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function reselectProbe() {
    setReselectHint(null);
    if (
      block &&
      reselectOpensNewEntry({
        isEdit,
        savedProbeKey: block.probe_key,
        savedLotNumber: block.probe_lot_number,
        draftProbeKey: draft.probeKey,
      })
    ) {
      if (newAreaOpen || !railSend) {
        setReselectHint(`Save or cancel the new area ${isNewView ? "above" : "below"} first. This area's recorded probe stays as it is.`);
        return;
      }
      if (dirty) {
        setReselectHint("Save or cancel the changes to this area first. Its recorded probe stays as it is.");
        return;
      }
      railSend("reselect", block.id);
      closeForm();
      return;
    }
    const result = resolveProbeReselect({
      probeKey: draft.probeKey,
      inventoryItemId: draft.probeInventoryItemId,
      lotNumber: draft.probeLotNumber,
      inventory: probeLotInventory,
      suggestion: resolveProbeLotSuggestion(draft.probeKey, probeLotSuggestions),
    });
    setDraft((d) => ({ ...d, ...probeReselectDraftPatch(result) }));
    setLotOwnerProbeKey(draft.probeKey);
    setLotStatus(result.kind === "manual" ? "manual" : null);
    setReselectResult(result);
  }

  function copySettings() {
    const candidates = (savedBlocks && savedBlocks.length > 0
      ? savedBlocks
      : previousBlock
        ? [previousBlock]
        : []
    ).filter((b) => !block || b.id !== block.id);
    if (candidates.length === 0) {
      setCopyMessage("No previous treatment area to copy from.");
      return;
    }
    const matching = candidates.filter((b) => copySourceMatchesMachine(machineKind, b));
    if (matching.length === 0) {
      setCopyMessage(
        "Those settings are from a different machine, so they were not copied. Enter this area's settings directly.",
      );
      return;
    }
    const wantedArea = draft.primaryArea.trim().toLowerCase();
    const areaMatch = wantedArea
      ? [...matching]
          .reverse()
          .find((b) => (b.primary_area ?? "").trim().toLowerCase() === wantedArea)
      : undefined;
    const source = areaMatch ?? matching[matching.length - 1];
    const firstEntry = firstLiveEntry(source.electrolysis_entries);
    const linkable = new Set(
      activeProbeLotOptionsForProbe(
        probeLotInventory,
        source.probe_key ?? "",
      ).map((o) => o.id),
    );
    const patch = buildTreatmentSetupDraftPatch(source, firstEntry, linkable);
    setDraft((d) => ({ ...d, ...copyPatchForMachine(machineKind, patch) }));
    setLotOwnerProbeKey(patch.probeKey);
    setLotStatus(patch.probeLotNumber.trim() !== "" ? "copied" : null);
    const sourceName = source.primary_area?.trim() || source.block_name?.trim();
    if (areaMatch) {
      setCopyMessage(
        `Copied settings from the ${sourceName ?? "matching"} area in this session.`,
      );
    } else if (wantedArea && sourceName) {
      setCopyMessage(
        `No earlier ${draft.primaryArea.trim()} settings in this session; copied from ${sourceName}.`,
      );
    } else {
      setCopyMessage(
        sourceName
          ? `Copied settings from ${sourceName} in this session.`
          : "Copied settings from the previous area in this session.",
      );
    }
  }

  const [askedReuse, setAskedReuse] = useState<ReuseRequest | null>(null);
  const settingsEntered = blockSettingsEntered(draft, isEdit ? null : defaultMachineFrequency) ||
    machineDraftHasEntries(machineDraft) || identityDirty ||
    reuse?.kind === "native" ||
    (!block && convertParkStore.current.size > 0);
  const reuseHeld = draftFrozen || multiplexLoad === "loading" || revisionUnresolved || identityWritePending || resume.state === "checking" || resume.state === "saved" || resumeChoicePending;
  function clearMachineChoice(kind: "none" | "legacy" | "native") {
    setMachineKind(kind);
    setMachineDraft(null);
    onIdentityDraft(null, true);
    dispatchMultiplex({ t: "legacy" });
  }
  function reuseSettings(source: ReuseSource) {
    if (reuseHeld) return;
    parkedLegacyRef.current = null;
    setDraft((d) => applyReusedSettings(d, source.settings));
    setLotOwnerProbeKey(source.settings.probeKey);
    setLotStatus(null);
    setReselectResult(null);
    setReselectHint(null);
    setCopyMessage(reuseNote(source));
    if (block) return;
    clearMachineChoice(source.kind);
    setReuse((before) => appliedReuse(source, (before?.seq ?? 0) + 1));
  }
  const savedNative = Boolean(block) && (machineKind === "native" || multiplexSaved);
  const usable = (sources: ReuseSource[]) => (block ? sourcesForSavedBlock(sources, { id: block.id, native: savedNative }) : sources);
  useEffect(() => {
    takeFromCard.current = (source) => {
      if (reuseHeld || usable([source]).length === 0) return false;
      if (settingsEntered) setAskedReuse({ from: "visit", source });
      else reuseSettings(source);
      formRef.current?.scrollIntoView({ block: "start" });
      return true;
    };
  });

  const [heldPassIds] = useState(livePassIds);
  const saveBlocked =
    pending ||
    multiplexLoad === "loading" ||
    resume.state === "checking" ||
    resume.state === "saved" ||
    resumeChoicePending ||
    resumedNeedsSettings ||
    resumedUnconfirmed ||
    revisionUnresolved ||
    identityWritePending ||
    Boolean(reuse?.settingsUnavailable || (reuse?.machine.identity && !draftMachineSelected));

  const lastLanding = useRef(copyLandingId);
  const pristineCreate = !block && !reuse && !saveBlocked && !resumeOwnsKey && !kept.offer &&
    !resumedSaveKey && !pendingSaveKey && !hasSettingsToSend && !machineDraft?.blocking &&
    blockNothingToSave({ dirty, identityDirty, error, saveUnresolved });
  useEffect(() => {
    if (lastLanding.current === copyLandingId) return;
    lastLanding.current = copyLandingId;
    if (copyLandingId && pristineCreate) closeForm();
  });

  const emptyBlock = isNewView && !block && !reuse && !resumeOwnsKey && !resumedSaveKey && !pendingSaveKey &&
    !dirty && !identityDirty && !saveUnresolved && draft.areas.length === 0 && draft.primaryArea.trim() === "";
  const emptyMessage = openedAfterSave ? EMPTY_NEXT_BLOCK : EMPTY_BLOCK;
  const [pressedEmpty, setPressedEmpty] = useState(false);

  const heldMessage = multiplexLoad === "loading" ? MULTIPLEX_LOADING_MESSAGE : "This area is not ready to save.";

  function holdForKept(): Promise<SaveOutcome> {
    setError(KEPT_DRAFT_UNDECIDED);
    return Promise.resolve({ status: "held", message: KEPT_DRAFT_UNDECIDED });
  }

  function runSave(): Promise<SaveOutcome> {
    const labelOnlyIdle = labelOnlyOpen && !(machineDraft && machineDraft.groups.length > 0);
    return runSaveFor(labelOnlyIdle && parkedLegacyRef.current ? { ...draft, ...parkedLegacyRef.current } : draft, labelOnlyIdle);
  }
  function runSaveFor(draft: Draft, labelOnlyIdle: boolean): Promise<SaveOutcome> {
    if (saveBlocked) return Promise.resolve({ status: "held", message: heldMessage });
    if (kept.offer) return holdForKept();
    if (readingsTyped) {
      setPressedReadings(true);
      formRef.current?.querySelector('[data-testid="machine-reading-save"]')?.scrollIntoView({ block: "center" });
      return Promise.resolve({ status: "held", message: READINGS_NOT_SAVED });
    }
    if (emptyBlock) {
      setPressedEmpty(true);
      return Promise.resolve({ status: "held", message: emptyMessage });
    }
    const fail = (message: string): Promise<SaveOutcome> => {
      setError(message);
      return Promise.resolve({ status: "failed", message });
    };
    setError(null);
    if (block && !samePass(openedPass, firstEntry ?? null)) {
      return fail("This settings block was changed elsewhere. Reload the session and re-apply your edit.");
    }
    const recorded = firstEntry?.observation_chips;
    if (recorded != null && (!Array.isArray(recorded) || normalizeChips(recorded).length !== recorded.length)) {
      return fail("Some recorded findings could not be loaded. Nothing was saved. Contact support before editing this area.");
    }
    if (multiplexLoad === "failed" && !labelOnlyIdle) return fail(MULTIPLEX_LOAD_FAILED_MESSAGE);
    if (machineDraft?.blocking) {
      return fail(machineDraft.blocking);
    }
    const el = draft.energyLevel.trim();
    const elNum = el === "" ? null : Number(el);
    if (el !== "" && (!Number.isFinite(elNum) || (elNum as number) < 0)) {
      return fail("Energy level must be a non-negative number.");
    }
    const min = draft.minutes.trim();
    const minutesNum = min === "" ? null : parseInt(min, 10);
    if (
      min !== "" &&
      (!Number.isFinite(minutesNum) ||
        (minutesNum as number) < 0 ||
        (minutesNum as number) > MINUTES_MAX)
    ) {
      return fail(`Minutes must be between 0 and ${MINUTES_MAX}.`);
    }
    const trimmedArea = draft.primaryArea.trim();
    if (trimmedArea.length > PRIMARY_AREA_MAX) {
      return fail(`Treatment area must be ${PRIMARY_AREA_MAX} characters or fewer.`);
    }
    const areaIsCustom =
      trimmedArea.length > 0 && !isCanonicalTreatmentArea(trimmedArea);
    const trimmedDetail = draft.customAreaDetail.trim();
    if (trimmedDetail.length > CUSTOM_AREA_DETAIL_MAX) {
      return fail(`Specifics must be ${CUSTOM_AREA_DETAIL_MAX} characters or fewer.`);
    }

    const tInt = parseOptionalNumber(draft.thermolysisIntensityPercent, {
      int: true,
      min: 0,
      max: 100,
      label: "Thermolysis intensity",
    });
    if (!tInt.ok) return fail(tInt.error);
    const tDur = parseOptionalNumber(draft.thermolysisDurationSeconds, {
      min: 0,
      label: "Thermolysis duration",
    });
    if (!tDur.ok) return fail(tDur.error);
    const gMa = parseOptionalNumber(draft.galvanicMa, {
      min: 0,
      label: "Galvanic mA",
    });
    if (!gMa.ok) return fail(gMa.error);
    const gDur = parseOptionalNumber(draft.galvanicDurationSeconds, {
      int: true,
      min: 0,
      label: "Galvanic duration",
    });
    if (!gDur.ok) return fail(gDur.error);
    const ul = parseOptionalNumber(draft.unitsOfLye, {
      min: 0,
      label: "Units of lye",
    });
    if (!ul.ok) return fail(ul.error);
    const hairs = parseOptionalNumber(draft.hairsTreated, {
      int: true,
      min: 0,
      label: "Total hairs treated",
    });
    if (!hairs.ok) return fail(hairs.error);
    const pulseStr = draft.pulseCount.trim();
    const pulseCount = pulseStr === "" ? null : parseInt(pulseStr, 10);
    let pulseDelaySeconds: number | null = null;
    if (pulseCount != null && pulseCount > 1 && draft.pulseDelay.trim() !== "") {
      const pd = Number(draft.pulseDelay);
      if (!Number.isFinite(pd) || pd < PULSE_DELAY_MIN || pd > PULSE_DELAY_MAX) {
        return fail("Pulse delay must be between 0.03 and 1.90 seconds.");
      }
      pulseDelaySeconds = Math.round(pd * 100) / 100;
    }

    const clinicalResponse = {
      toleranceRating: draft.toleranceRating
        ? parseInt(draft.toleranceRating, 10)
        : null,
      reactionType:
        draft.reactionType &&
        isReactionType(draft.reactionType) &&
        isChipSelected(
          draft.observationChips,
          reactionTypeLabel(draft.reactionType as ReactionType),
        )
          ? draft.reactionType
          : null,
      reactionNotes: draft.reactionNotes.trim() || null,
      cautionForNextSession: draft.cautionForNextSession,
      cautionNote: draft.cautionNote.trim() || null,
      numbingStatus: draft.numbingStatus || null,
      numbingNotes: draft.numbingNotes,
    };

    const findings = findingsToSave(draft, initialDraft(block, firstEntry, null, null, initialAreas), firstEntry);
    const readings = {
      thermolysisIntensityPercent: tInt.value,
      thermolysisDurationSeconds: tDur.value,
      galvanicMa: gMa.value,
      galvanicDurationSeconds: gDur.value,
      unitsOfLye: ul.value,
      pulseCount,
      pulseDelaySeconds,
      hairsTreated: hairs.value,
      ...findings,
    };

    const convertSave = Boolean(block && convertEligible && multiplexSelected && multiplexRoute && !labelOnlyIdle);
    const attachedSetup = convertSave ? null : machineSetupForSave();
    return (async (): Promise<SaveOutcome> => {
      if (convertSave && block && multiplexRoute) {
        const chosen = machineDraft;
        const handoffGroups = chosen ? chosen.groups.filter((g) => g.readings.length > 0).map((g) => ({ ...g })) : [];
        const res = await convertAreaToMultiplexAction({
          clientId,
          sessionId,
          blockId: block.id,
          multiplexDeviceId: multiplexRoute.deviceId,
          replacementToken,
          expectedUpdatedAt: blockVersion,
          legacyPassIds: heldPassIds ?? [],
          shared: {
            minutesPerformed: minutesNum,
            probeOptionKey: draft.probeKey || null,
            probeLotNumber: draft.probeLotNumber.trim() || null,
            probeLotConfirmed: draft.probeLotConfirmed,
            probeInventoryItemId: draft.probeInventoryItemId,
            areas: draft.areas,
            readings: { hairsTreated: hairs.value, ...findings },
            ...clinicalResponse,
          },
          initialSetup: chosen && handoffGroups.length > 0 ? { machineId: chosen.identity.deviceId as string, modeKey: chosen.identity.modeKey as string, idempotencyKey: CONVERT_KEY_PLACEHOLDER, groups: handoffGroups } : null,
        }).catch(() => ({ ok: false as const, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true as const, unresolved: true as const, replacementToken: undefined }));
        if (!res.ok) {
          setError(res.error);
          if (res.replacementToken) setReplacementToken(res.replacementToken);
          if (res.partial || res.unresolved) setLabelOnlyOpen(false);
          if (res.unresolved) {
            setSaveUnresolved(true);
            return { status: "unknown" };
          }
          setSaveUnresolved(false);
          return { status: "failed", message: res.error };
        }
        parkedLegacyRef.current = null;
        setReplacementToken(null);
        setSaveConfirmed(true);
        closeForm();
        router.refresh();
        return { status: "saved" };
      }
      if (block) {
        const res = await updateTreatmentAreaWithEntryAction({
          clientId,
          sessionId,
          blockId: block.id,
          firstEntryId: firstEntry?.id ?? null,
          expectedUpdatedAt: blockVersion,
          mode: (draft.mode || null) as SessionMode | null,
          apilusModality: (draft.apilusModality || null) as
            | ApilusModality
            | null,
          energyLevel: elNum,
          minutesPerformed: minutesNum,
          probeOptionKey: draft.probeKey || null,
          probeLotNumber: draft.probeLotNumber.trim() || null,
          probeLotConfirmed: draft.probeLotConfirmed,
          probeInventoryItemId: draft.probeInventoryItemId,
          machineFrequency: (draft.machineFrequency || null) as
            | MachineFrequency
            | null,
          primaryArea: trimmedArea || null,
          side: draft.side || null,
          customAreaDetail: trimmedDetail || null,
          areaIsCustom,
          areas: draft.areas,
          readings,
          ...clinicalResponse,
        }).catch(() => ({
          ok: false as const,
          error: EDIT_SAVE_UNCONFIRMED,
        }));
        if (!res.ok) {
          setError(res.error);
          return res.error === EDIT_SAVE_UNCONFIRMED ? { status: "unknown" } : { status: "failed", message: res.error };
        }
        setSaveConfirmed(true);
        closeForm();
        return { status: "saved" };
      }
      const nativeCreate = machineKind === "native";
      const bareKey = attachedSetup ? null : (bareCreateKeyRef.current ??= crypto.randomUUID());
      createAttemptRef.current ??= { identity: identityDraftRef.current, unresolved: false };
      const attemptIdentity = createAttemptRef.current.identity;
      const markUnconfirmed = kept.captureCreateDraft();
      const res = await createTreatmentAreaWithEntryAction({
        clientId,
        sessionId,
        createKey: bareKey,
        mode: nativeCreate ? null : ((draft.mode || null) as ElectrolysisMode | null),
        apilusModality: nativeCreate ? null : ((draft.apilusModality || null) as ApilusModality | null),
        energyLevel: nativeCreate ? null : elNum,
        minutesPerformed: minutesNum,
        probeOptionKey: draft.probeKey || null,
        probeLotNumber: draft.probeLotNumber.trim() || null,
        probeLotConfirmed: draft.probeLotConfirmed,
          probeInventoryItemId: draft.probeInventoryItemId,
        machineFrequency: nativeCreate ? null : ((draft.machineFrequency || null) as MachineFrequency | null),
        primaryArea: trimmedArea || null,
        side: draft.side || null,
        customAreaDetail: trimmedDetail || null,
        areaIsCustom,
        areas: draft.areas,
        readings: nativeCreate
          ? { ...readings, thermolysisIntensityPercent: null, thermolysisDurationSeconds: null, galvanicMa: null, galvanicDurationSeconds: null, unitsOfLye: null, pulseCount: null, pulseDelaySeconds: null }
          : readings,
        ...clinicalResponse,
        initialSetup: attachedSetup,
        machineIdentity: attemptIdentity
          ? {
              machineId: attemptIdentity.deviceId,
              modeKey: attemptIdentity.modeKey,
              profileId: attemptIdentity.profileId,
            }
          : null,
      }).catch(() => {
        return {
          ok: false as const,
          error: INITIAL_SAVE_UNRESOLVED,
          unresolved: true,
        };
      });
      if (!res.ok) {
        if ("unresolved" in res && res.unresolved) {
          markUnconfirmed?.();
          createAttemptRef.current.unresolved = true;
          setError(res.error);
          setSaveUnresolved(true);
          return { status: "unknown" };
        } else if (createAttemptRef.current.unresolved) {
          setError(CREATE_REFUSED_AFTER_LOST_ANSWER);
          setSaveUnresolved(true);
          return { status: "unknown" };
        } else {
          setError(res.error);
          bareCreateKeyRef.current = null;
          createAttemptRef.current = null;
          return { status: "failed", message: res.error };
        }
      }
      bareCreateKeyRef.current = null;
      createAttemptRef.current = null;
      setPendingSaveKey(null);
      setSaveUnresolved(false);
      setSaveConfirmed(true);
      closeForm();
      return { status: "saved" };
    })();
  }

  function submit() {
    startTransition(async () => {
      await runSave();
    });
  }

  function submitAndAddAnother() {
    startTransition(async () => {
      const outcome = await runSave();
      if (outcome.status === "saved") onSavedAddAnother?.();
    });
  }

  const saveRootRef = useRef<HTMLDivElement>(null);
  useRegisterVisitSaver(`block:${block?.id ?? "new"}`, block ? "Treatment area" : "New treatment area", saveRootRef, () => {
    if (saveBlocked) {
      if (multiplexLoad === "loading") setVisitNoticeSeq(multiplexState.seq);
      return Promise.resolve<SaveOutcome>({ status: "held", message: heldMessage });
    }
    if (multiplexLoad === "failed" && !(labelOnlyOpen && !(machineDraft && machineDraft.groups.length > 0))) {
      setVisitNoticeSeq(multiplexState.seq);
      return Promise.resolve<SaveOutcome>({ status: "held", message: MULTIPLEX_LOAD_FAILED_MESSAGE });
    }
    if (kept.offer) return holdForKept();
    if (blockNothingToSave({ dirty, identityDirty, error, saveUnresolved })) return Promise.resolve<SaveOutcome>({ status: "nothing" });
    let p!: Promise<SaveOutcome>;
    startTransition(async () => {
      p = runSave();
      await p;
    });
    return p;
  });

  function bumpPulse(delta: number) {
    const current = parseInt(draft.pulseCount, 10);
    const base = Number.isFinite(current) ? current : PULSE_COUNT_DEFAULT;
    const next = Math.min(
      PULSE_COUNT_MAX,
      Math.max(PULSE_COUNT_MIN, base + delta),
    );
    update("pulseCount", String(next));
  }

  const mode = draft.mode;
  const modeSections = resolveModeSections(mode);
  const showModality = modeSections.showModality;
  const modelForModes = chosenModel ?? block?.machine_profile_id ?? null;
  const modalityOptions = selectableApilusModalities(mode, modelForModes, block?.apilus_modality, draft.apilusModality);

  const isOmniblend = draft.apilusModality === "Omniblend";
  const shortNames = isNewView && mode !== "blend";
  const energyLevel = showLegacyFields && (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">Energy level (EL)</span>
      <input
        type="number"
        inputMode="decimal"
        step="1"
        min={0}
        value={draft.energyLevel}
        onChange={(e) => update("energyLevel", e.target.value)}
        className="max-w-[16rem] rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
  );

  const thermoSection =
    showLegacyFields && modeSections.showThermo ? (
      <div data-reading-group={mode === "blend" ? "thermolysis" : ""} className="flex flex-col gap-3">
        {mode === "blend" && (
          <SectionLabel>
            Thermolysis
          </SectionLabel>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {!isOmniblend && (
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">
                <ReadingName short={shortNames}>Thermolysis duration (s)</ReadingName>
              </span>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min={0}
                value={draft.thermolysisDurationSeconds}
                onChange={(e) =>
                  update("thermolysisDurationSeconds", e.target.value)
                }
                className={READING_INPUT_CLS}
              />
            </label>
          )}
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium"><ReadingName short={shortNames}>Thermolysis intensity %</ReadingName></span>
            <input
              type="number"
              inputMode="numeric"
              step="1"
              min={0}
              max={100}
              value={draft.thermolysisIntensityPercent}
              onChange={(e) =>
                update("thermolysisIntensityPercent", e.target.value)
              }
              className={READING_INPUT_CLS}
            />
          </label>
        </div>
        <div data-pulse="" className="flex flex-col gap-1.5">
          <span className="text-sm font-medium"><ReadingName short={isNewView}>Thermolysis pulse count</ReadingName></span>
          <div className="flex items-stretch gap-2">
            <button
              type="button"
              onClick={() => bumpPulse(-1)}
              aria-label="Decrease thermolysis pulse count"
              className="rounded-md border border-neutral-300 px-4 text-lg font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
            >
              −
            </button>
            <input
              type="number"
              inputMode="numeric"
              min={PULSE_COUNT_MIN}
              max={PULSE_COUNT_MAX}
              value={draft.pulseCount}
              onChange={(e) => update("pulseCount", e.target.value)}
              className="w-20 rounded-md border border-neutral-300 bg-white px-3 py-3 text-center text-base tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
            />
            <button
              type="button"
              onClick={() => bumpPulse(1)}
              aria-label="Increase thermolysis pulse count"
              className="rounded-md border border-neutral-300 px-4 text-lg font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
            >
              +
            </button>
            <span data-field-help="" className="self-center text-xs text-neutral-500">
              Pulses per hair (1 to {PULSE_COUNT_MAX}).
            </span>
          </div>
          {Number(draft.pulseCount) > 1 && (
            <div data-pulse-delay="" className="mt-2 flex flex-col gap-1.5">
              <span className="text-sm font-medium">Pulse delay</span>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min={PULSE_DELAY_MIN}
                  max={PULSE_DELAY_MAX}
                  value={draft.pulseDelay}
                  onChange={(e) => update("pulseDelay", e.target.value)}
                  aria-label="Pulse delay in seconds"
                  className="w-24 rounded-md border border-neutral-300 bg-white px-3 py-3 text-center text-base tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
                />
                <span className="text-sm text-neutral-500">seconds</span>
              </div>
              <span data-field-help="" className="text-xs text-neutral-500">
                Time between high-frequency pulses ({PULSE_DELAY_MIN} to{" "}
                {PULSE_DELAY_MAX}s; default {PULSE_DELAY_DEFAULT}).
              </span>
            </div>
          )}
        </div>
      </div>
    ) : null;

  const galvSection =
    showLegacyFields && modeSections.showGalv ? (
      <div data-reading-group={mode === "blend" ? "galvanic" : ""} className="flex flex-col gap-3">
        {mode === "blend" && (
          <SectionLabel>
            Galvanic
          </SectionLabel>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Units of lye (UL)</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              min={0}
              value={draft.unitsOfLye}
              onChange={(e) => update("unitsOfLye", e.target.value)}
              className={READING_INPUT_CLS}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium"><ReadingName short={shortNames}>Galvanic duration (s)</ReadingName></span>
            <input
              type="number"
              inputMode="numeric"
              step="1"
              min={0}
              value={draft.galvanicDurationSeconds}
              onChange={(e) =>
                update("galvanicDurationSeconds", e.target.value)
              }
              className={READING_INPUT_CLS}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Galvanic mA</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min={0}
              value={draft.galvanicMa}
              onChange={(e) => update("galvanicMa", e.target.value)}
              className={READING_INPUT_CLS}
            />
          </label>
        </div>
      </div>
    ) : null;

  const machineSection = (
    <Fragment key="machine">
      <DraftRegistryProvider api={draftRegistry.api} view={draftRegistry.view}>
      <KeptReadingsContext.Provider value={keptReadingsApi}>
      <MachineFirstSetupConnected
        key={convertEligible ? "convert" : "saved"}
        blockId={block?.id ?? null}
        clientId={clientId}
        sessionId={sessionId}
        onSettingDraft={block ? (convertEligible ? onConversionDraftChanged : undefined) : onSettingDraftChanged}
        settingDraftFrozen={draftFrozen}
        onIdentityWritePending={setIdentityWritePending}
        holdAutoSelect={convertEligible || convertEntered || legacyConvertible || autoSelectHeld(draft, defaultMachineFrequency, block?.machine_frequency)}
        convertFromLegacy={convertEligible}
        convertOffered={legacyConvertible}
        parkStore={convertParkStore}
        openOnMount={!block && (openMachineForNewArea || Boolean(reuse?.machine.identity))}
        soleMachine={soleMachine}
        reuse={reuse?.machine ?? null}
        reuseSeq={reuse?.seq ?? 0}
        savedIdentity={
          block
            ? {
                profileId: block.machine_profile_id ?? null,
                deviceId: block.studio_machine_id ?? null,
                modeKey: block.machine_mode_key ?? null,
              }
            : null
        }
        onKindChange={onKindChange}
        multiplexRequest={multiplexRequest}
        multiplexLoadToken={multiplexLoadToken}
        onMultiplexRoute={setMultiplexRoute}
        onMultiplexSettled={(token, result) => dispatchMultiplex({ t: "settled", token, result })}
        onMultiplexOutcome={(token, outcome) => dispatchMultiplex({ t: outcome === "applied" ? "applied" : "notApplied", token })}
        onPanelPresence={onMultiplexPanelPresence}
        readingsHost={readingsHost}
        modeHost={modeHost}
        onSavedDeviceChange={(id) => {
          setWrittenDeviceId(id);
          dispatchMultiplex({ t: "identityWritten" });
        }}
        onIdentityDraft={block && !convertEligible ? undefined : onIdentityDraft}
        onChosenModel={setChosenModel}
        blockVersion={blockVersion}
        legacyReadingsLocked={legacyDataLocked}
        onBlockVersion={(token) => {
          if (block) setHeldVersion(token);
        }}
      />
      </KeptReadingsContext.Provider>
      </DraftRegistryProvider>

      {copyMessage && !isNewView && (
        <p className="text-xs text-neutral-600 dark:text-neutral-400" role="status">
          {copyMessage}
        </p>
      )}
    </Fragment>
  );
  const areasSection = (
    <Fragment key="areas">
      <MultiAreaEditor
        value={draft.areas}
        onChange={(areas) => update("areas", areas)}
        idPrefix={`area-${block?.id ?? "new"}-${sessionId}`}
      />
    </Fragment>
  );

  const toleranceSection = (
    <div key="tolerance" data-finding-row="" className="flex flex-col gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
      <div>
        <span className="text-sm font-medium">{isNewView ? "Tolerance" : "Client tolerance"}</span>
        <p data-field-help="" className="text-xs text-neutral-500">
          Optional. How did the client tolerate this area?
        </p>
      </div>
      <div data-tolerance-options="" role="group" aria-label="Client tolerance" className="flex flex-wrap gap-2">
        {TOLERANCE_OPTIONS.map((opt) => {
          const value = String(opt.value);
          const selected = draft.toleranceRating === value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={selected}
              onClick={() =>
                update("toleranceRating", selected ? "" : value)
              }
              className={
                selected
                  ? "rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
                  : "rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300"
              }
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );

  const observationsSection = (
    <div key="observations" data-findings="" className="flex flex-col gap-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
      <div data-field-help="">
        <span className="text-sm font-medium">
          {OBSERVATIONS_RESPONSE_HEADING}
        </span>
        <p className="text-xs text-neutral-500">
          {OBSERVATIONS_RESPONSE_HELPER}
        </p>
      </div>
      <div data-finding-groups="" className="flex flex-col gap-3">
        {observationChipGroups(MERGED_OBSERVATION_CHIPS).map((group) => findingRows(group, isNewView).map((g) => (
          <div key={g.key} role="group" aria-label={g.label} data-testid={`obs-group-${g.key}`} data-finding-row={g.key} className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-neutral-500">{g.label}</span>
            <div className="flex flex-wrap gap-2">
              {g.chips.map((c) => {
                const selected = isChipSelected(draft.observationChips, c);
                return (
                  <button
                    key={c}
                    type="button"
                    data-testid={`obs-chip-${c}`}
                    aria-pressed={selected}
                    onClick={() =>
                      update("observationChips", toggleFindingChip(draft.observationChips, c))
                    }
                    className={
                      selected
                        ? "min-h-11 pointer-fine:min-h-0 rounded-full bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-neutral-900"
                        : "min-h-11 pointer-fine:min-h-0 rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs text-neutral-700 hover:border-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-900"
                    }
                  >
                    {selected || isNewView ? c : `+ ${c}`}
                  </button>
                );
              })}
            </div>
          </div>
        )))}
      </div>
      <div className={isNewView ? "sr-only" : "contents"}>
        <SelectedObservations chips={draft.observationChips} />
      </div>
      {draft.reactionNotes.trim() !== "" && (
        <textarea
          rows={2}
          value={draft.reactionNotes}
          onChange={(e) => update("reactionNotes", e.target.value)}
          aria-label="Legacy response note"
          className="w-full resize-y rounded-md border border-neutral-300 bg-white px-3 py-3 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
      )}
    </div>
  );

  const notesSection = (
      <label key="notes" className="-mt-3 flex flex-col gap-1">
        <SectionLabel>
          {ADDITIONAL_NOTES_HEADING}
        </SectionLabel>
        <span data-grow={draft.comments} className="contents">
        <textarea
          rows={8}
          value={draft.comments}
          onChange={(e) => update("comments", e.target.value)}
          data-testid="additional-notes"
          placeholder="Add any details not covered by the findings above"
          className="w-full min-h-[12rem] resize-y rounded-md border border-neutral-300 bg-white px-3 py-3 text-base leading-relaxed outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
        </span>
        <span data-field-help="" className="text-xs text-neutral-500">
          {ADDITIONAL_NOTES_HELPER}
        </span>
      </label>
  );

  const saveState: SaveState | null = pending
    ? { status: "saving" }
    : error
      ? { status: "failed", message: error }
      : dirty
        ? { status: "unsaved" }
        : isEdit
          ? { status: "saved" }
          : null;
  const saveStatus = saveState && (
    <SaveStatus
      state={saveState}
      onRetry={saveBlocked ? undefined : () => submit()}
    />
  );
  const problemText = readingsNotice ?? error ?? multiplexNotice ?? (stayedWith === draftNow ? "Save or cancel this area before you open another." : null);
  const problem = problemText && (
    <p className="text-sm text-red-600 dark:text-red-400" role="alert">
      {problemText}
    </p>
  );
  const areaNames = draft.areas.map(formatAreaLabel);
  const barName = areaNames.length > 2
    ? `${areaNames[0]} and ${areaNames.length - 1} more`
    : areaNames.join(", ") || displayArea(draft.primaryArea.trim()) || (isEdit ? "This block" : "New block");
  const cancelButton = (
    <button
      type="button"
      onClick={cancelForm}
      disabled={
        pending ||
        saveUnresolved ||
        revisionUnresolved ||
        resume.state === "checking"
      }
      data-testid="cancel-treatment-area"
      className="rounded-md border border-neutral-300 px-5 py-3 text-sm hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
    >
      Cancel
    </button>
  );
  const resumePanels = (
    <>
      {resume.state === "saved" && (
        <div
          className="rounded-md border border-neutral-200 bg-neutral-50 p-3 text-sm text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300"
          role="status"
          data-testid="initial-save-already-saved"
          data-block-id={resume.blockId}
        >
          <p>{INITIAL_SAVE_ALREADY_SAVED}</p>
          <button
            type="button"
            onClick={cancelForm}
            className="mt-2 underline"
            data-testid="initial-save-already-saved-close"
          >
            Close
          </button>
        </div>
      )}

      {resumeChoicePending && (
        <div
          className="flex flex-col gap-2 rounded-md border border-neutral-200 bg-neutral-50 p-3 text-sm text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300"
          role="status"
          data-testid="initial-save-resume-choice"
        >
          <p>{RESUME_CHOICE_PROMPT}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={chooseResume}
              data-testid="initial-save-resume-choice-resume"
              className="rounded-md border border-neutral-300 px-3 py-2 text-sm font-medium hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              {RESUME_CHOICE_RESUME}
            </button>
            <button
              type="button"
              onClick={chooseStartNew}
              data-testid="initial-save-resume-choice-new"
              className="rounded-md border border-neutral-300 px-3 py-2 text-sm font-medium hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              {RESUME_CHOICE_NEW}
            </button>
          </div>
        </div>
      )}

      {resumeUnsettled && resumeChoice === "resume" && (
        <div
          className="flex flex-col gap-2 rounded-md border border-neutral-200 bg-neutral-50 p-3 text-sm text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300"
          data-testid="initial-save-resume-reconstruct"
        >
          <p>{RESUME_RECONSTRUCT_NOTICE}</p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={resumedReconstructed}
              onChange={(e) => setResumedReconstructed(e.target.checked)}
              data-testid="initial-save-resume-reconstructed"
              className="mt-0.5 h-4 w-4"
            />
            <span>{RESUME_RECONSTRUCT_CONFIRM}</span>
          </label>
        </div>
      )}

      {resumedNeedsSettings && (
        <p
          className="text-sm text-neutral-700 dark:text-neutral-300"
          role="status"
          data-testid="initial-save-resume-needs-settings"
        >
          {INITIAL_SAVE_RESUME_NEEDS_SETTINGS}
        </p>
      )}

      {resume.state === "checking" && (
        <p
          className="text-sm text-neutral-600 dark:text-neutral-400"
          role="status"
          data-testid="initial-save-resume-checking"
        >
          Checking whether this treatment area was already saved…
        </p>
      )}
    </>
  );

  return (
    <div ref={formRef} data-focus-editor="" className="flex scroll-mt-28 flex-col gap-5 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
      <ConfirmDialog
        open={leaveAttempt !== null}
        title={leaveAttempt?.discard ? "Discard this block?" : leaveDialogCopy(leaveAttempt?.dirtyCount ?? 1, leaveAttempt?.keptCount).title}
        description={leaveAttempt?.discard ? "What you changed here is not saved and will be lost." : leaveDialogCopy(leaveAttempt?.dirtyCount ?? 1, leaveAttempt?.keptCount, leaveAttempt?.machineAgain).description}
        confirmLabel={leaveAttempt?.discard ? "Discard" : "Leave"}
        cancelLabel={leaveAttempt?.discard ? "Keep editing" : "Stay"}
        confirmProps={leaveAttempt?.discard ? discardPress.buttonProps : undefined}
        onConfirm={() => {
          if (!leaveAttempt?.discard || discardPress.accepts()) {
            const go = leaveAttempt?.proceed;
            setLeaveAttempt(null);
            go?.();
          }
        }}
        onCancel={() => setLeaveAttempt(null)}
      />
      {!isNewView && saveStatus}
      <div data-editor-title="" className="flex items-center justify-between gap-3">
        <h3 className="text-base font-medium">
          {isNewView ? (isEdit ? "Edit treatment block" : "New treatment block") : isEdit ? "Edit settings block" : "Add settings block"}
        </h3>
        {isNewView && reuseOffer && (
          <ReuseActions
            visit={usable(reuseOffer.visit)}
            visitNone={
              savedNative ? SAVED_MACHINE_SETTINGS
              : usable(reuseOffer.visit).length > 0 ? null
              : !block ? NO_VISIT_BLOCKS
              : reuseOffer.visit.some((s) => s.blockId !== block.id) ? OTHER_MACHINE : NO_OTHER_BLOCK
            }
            last={block ? {
              ...reuseOffer.last, sources: usable(reuseOffer.last.sources), load: null, bringAll: null,
              none: savedNative ? SAVED_MACHINE_SETTINGS : reuseOffer.last.none ?? (usable(reuseOffer.last.sources).length > 0 ? null : LAST_OTHER_MACHINE),
            } : reuseOffer.last}
            held={reuseHeld}
            entered={settingsEntered}
            onCopy={reuseSettings}
            asked={askedReuse}
            onAsk={setAskedReuse}
          />
        )}
        {!isNewView && !isEdit && previousBlock && (
          <button
            type="button"
            onClick={copySettings}
            disabled={pending || draftFrozen}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Copy settings from another area in this session
          </button>
        )}
      </div>
      {isNewView && copyMessage && (
        <p data-copy-note="" role="status" className="text-sm text-fg-muted">{copyMessage}</p>
      )}
      {kept.offer && (
        <KeptBlockDraft
          offer={kept.offer}
          current={draftCurrent}
          reviewNote={reviewNote}
          isEdit={isEdit}
          replaces={reuse ? "copied" : typed || (offeredReadings && openReadings?.edited) ? "typed" : null}
          readingsFit={readingsFit}
          busy={draftFrozen}
          onRestore={restoreKept}
          onDiscard={discardKept}
        />
      )}
      {restoredNotice && (
        <p role="status" data-testid="kept-block-draft-restored" className="text-sm text-neutral-700 dark:text-neutral-300">
          {restoredNotice}
        </p>
      )}

      {isNewView
        ? [
            <Fragment key="resume">{resumePanels}</Fragment>,
            <div key="step-areas" data-step-row="">
              <NewViewStep n={1} title="Treatment areas" />
              <NewViewHint testId="new-view-hint-areas">
                {draft.areas.length > 0 ? `${draft.areas.length} selected` : "Select all that apply"}
              </NewViewHint>
            </div>,
            areasSection,
            <div key="step-settings" data-step-row="">
              <NewViewStep n={2} title="Machine settings" />
              {(reuse ? draftMachineSelected : machineKind !== "none") && (
                <NewViewHint testId="new-view-hint-machine">
                  Your machine is already selected.
                </NewViewHint>
              )}
            </div>,
            reuse?.settingsUnavailable ? (
              <p key="settings-unavailable" role="status" className="text-sm text-amber-800 dark:text-amber-300">
                The source settings could not be loaded. Reload to try again, or start a new settings block.
              </p>
            ) : null,
            machineSection,
          ]
        : [machineSection, areasSection]}
      <div ref={setModeHost} data-cell="mode" className="flex flex-col gap-3 empty:hidden" />

      {showLegacyFields && !isNewView && (
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">Machine frequency</span>
        <div className="flex flex-wrap gap-2">
          {MACHINE_FREQUENCIES.map((f) => {
            const selected = draft.machineFrequency === f;
            return (
              <button
                key={f}
                type="button"
                aria-pressed={selected}
                onClick={() =>
                  update("machineFrequency", selected ? "" : (f as string))
                }
                className={`rounded-full border px-4 py-2 text-sm transition ${
                  selected
                    ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                    : "border-neutral-300 bg-white text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300"
                }`}
              >
                {f}
              </button>
            );
          })}
        </div>
      </div>
      )}

      {showModeControl && (
      <div data-cell="mode" className="flex flex-col gap-2">
        <span className="text-sm font-medium">Mode</span>
        <div role="group" aria-label="Mode" className="flex flex-wrap gap-2">
          {ELECTROLYSIS_MODES.map((m) => {
            const selected = multiplexSelected ? m.value === "thermo" : draft.mode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                aria-pressed={selected}
                disabled={multiplexSaved || draftFrozen || identityWritePending}
                onClick={() => {
                  if (!(multiplexSelected && m.value === "thermo")) {
                    let base: Draft = draft;
                    if (multiplexSelected && parkedLegacyRef.current) {
                      base = { ...draft, ...parkedLegacyRef.current };
                      parkedLegacyRef.current = null;
                    }
                    if (base !== draft) setDraft({ ...base, mode: selected ? "" : m.value });
                    else update("mode", selected ? "" : m.value);
                    dispatchMultiplex({ t: "legacy" });
                  }
                }}
                className={`rounded-full border px-4 py-2 text-sm transition ${
                  selected
                    ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                    : "border-neutral-300 bg-white text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300"
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
      </div>
      )}

      {isNewView && showModeControl && !mode && !multiplexSelected && (
        <label data-cell="modality" className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Modality</span>
          <select disabled data-testid="modality-waits" className="max-w-sm rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-950">
            <option>Choose a mode first</option>
          </select>
        </label>
      )}
      {((showLegacyFields && showModality) || multiplexSelected) && (
        <label data-cell="modality" className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Modality</span>
          <select
            data-testid="modality-select"
            value={multiplexSelected ? MULTIPLEX_MODALITY : draft.apilusModality}
            disabled={multiplexSaved || draftFrozen || identityWritePending}
            onChange={(e) => {
              const next = e.target.value;
              setLabelOnlyOpen(false);
              if (next === MULTIPLEX_MODALITY && (multiplexOffered || !block || legacyArea) && !multiplexSelected) {
                dispatchMultiplex({ t: "select" });
              } else if (multiplexSelected) {
                if (next !== MULTIPLEX_MODALITY) {
                  const back = parkedLegacyRef.current;
                  parkedLegacyRef.current = null;
                  setDraft({ ...draft, ...(back ?? {}), mode: "thermo", apilusModality: next });
                  dispatchMultiplex({ t: "legacy" });
                }
              } else {
                dispatchMultiplex({ t: "legacy" });
                setDraft((d) => ({
                  ...d,
                  apilusModality: next,
                  ...(next === "Omniblend"
                    ? { thermolysisDurationSeconds: "" }
                    : {}),
                }));
              }
            }}
            className="max-w-sm rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
          >
            <option value="">Select…</option>
            {(multiplexSelected ? selectableApilusModalities("thermo", modelForModes, block?.apilus_modality, draft.apilusModality) : modalityOptions).map((opt) => (
              <option key={opt} value={opt}>
                {apilusModalityLabel(opt)}
              </option>
            ))}
          </select>
        </label>
      )}

      {labelOnlyOpen && multiplexLoad === "failed" && (
        <div role="status" data-testid="multiplex-label-retry" className="flex flex-col gap-2 text-sm">
          <p>{MULTIPLEX_LOAD_FAILED_MESSAGE}</p>
          <button type="button" onClick={() => dispatchMultiplex({ t: "select" })} className="min-h-11 self-start rounded-md border border-neutral-400 px-4 text-sm font-medium">Retry</button>
          <p className="text-xs text-neutral-600">You can still save this area as it is.</p>
        </div>
      )}

      <div data-cell="probe" className="flex flex-col gap-2">
        <span className="text-sm font-medium">Probe</span>
        <span data-field-help="" className="text-xs text-neutral-500">
          Optional. Used for accurate electrolysis charting.
        </span>
        {!isEdit && !isNewView && priorProbe && !draft.probeKey && !draft.probeLotNumber && (
          <button
            type="button"
            disabled={pending || draftFrozen}
            data-testid="confirm-last-visit-probe"
            onClick={() => {
              setDraft(d => ({
                ...d,
                probeKey: priorProbe.key,
                probeLotNumber: priorProbe.lot,
                probeInventoryItemId: priorProbe.inventoryId,
                probeLotConfirmed: true,
              }));
              setLotOwnerProbeKey(priorProbe.key);
              setLotStatus(priorProbe.inventoryId ? null : "manual");
            }}
            className="min-h-11 self-start rounded-md border border-neutral-300 px-3 py-2 text-left text-sm dark:border-neutral-700"
          >
            Confirm last visit’s probe for today · {priorProbe.label} · Lot {priorProbe.lot}
            <span className="block text-xs text-neutral-500">
              {priorProbe.inventoryId ? "Inventory linked" : "Manual entry"}
            </span>
          </button>
        )}
        <ProbePicker
          key={draft.probeKey}
          value={draft.probeKey}
          onChange={(key) => {
            setReselectResult(null);
            setReselectHint(null);
            update("probeKey", key);
          }}
          onReselect={pending || draftFrozen ? undefined : reselectProbe}
        />
        {reselectHint && (
          <span role="status" data-testid="probe-reselect-hint" className="text-xs text-neutral-700 dark:text-neutral-300">
            {reselectHint}
          </span>
        )}
        {reselectResult && (
          <ProbeReselectNotice
            result={reselectResult}
            onChooseLot={(option) => {
              setDraft((d) => ({
                ...d,
                probeInventoryItemId: option.id,
                probeLotNumber: option.lotNumber,
                probeLotConfirmed: true,
              }));
              setLotOwnerProbeKey(draft.probeKey);
              setLotStatus(null);
              setReselectResult({ kind: "same-lot", option });
            }}
          />
        )}
        <div data-probe-lot="" className="flex flex-col gap-1">
          <span className="text-sm font-medium">Probe lot/batch number</span>
          <ProbeLotSelect
            value={draft.probeLotNumber}
            selectedInventoryItemId={draft.probeInventoryItemId}
            options={probeOptions}
            inventoryHref="/records?section=sterile"
            onSelectInventory={(option) => {
              setReselectResult(null);
              setDraft((d) => ({
                ...d,
                probeInventoryItemId: option.id,
                probeLotNumber: option.lotNumber,
                probeLotConfirmed: false,
              }));
              setLotOwnerProbeKey(draft.probeKey);
              setLotStatus(null);
            }}
            onManualChange={(value) => {
              setReselectResult(null);
              setDraft((d) => ({
                ...d,
                probeInventoryItemId: null,
                probeLotNumber: value,
                probeLotConfirmed: false,
              }));
              setLotOwnerProbeKey(draft.probeKey);
              setLotStatus(value.trim() !== "" ? "manual" : null);
            }}
          />
          {lotSourceMessage && (
            <span
              data-testid="probe-lot-source"
              className="text-xs text-neutral-600 dark:text-neutral-400"
            >
              {lotSourceMessage}
            </span>
          )}
          <span data-field-help="" className="text-xs text-neutral-500">
            Used for health inspection and client procedure records.
          </span>
        </div>

        {draft.probeLotNumber.trim() !== "" && (
          <div data-probe-confirm="" className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              aria-pressed={draft.probeLotConfirmed}
              onClick={() =>
                update("probeLotConfirmed", !draft.probeLotConfirmed)
              }
              className={
                draft.probeLotConfirmed
                  ? "rounded-full bg-emerald-600 px-3 py-1 font-medium text-white"
                  : "rounded-full border border-neutral-300 px-3 py-1 font-medium hover:border-neutral-500 dark:border-neutral-700"
              }
            >
              {draft.probeLotConfirmed
                ? "Confirmed ✓"
                : "Confirm lot/batch"}
            </button>
            {!draft.probeLotConfirmed && lotStatus === "manual" && (
              <span className="text-neutral-500">
                Lot/batch changed for this entry.
              </span>
            )}
          </div>
        )}
      </div>

      <div data-readings="" className="contents">
      <section aria-label={isNewView ? "Machine readings" : "Treatment readings"} className="flex flex-col gap-4 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        {isNewView ? (
          <span data-field-help="" className="text-sm font-medium">Machine readings</span>
        ) : (
          <span className="text-sm font-medium">Treatment readings</span>
        )}
        <div ref={setReadingsHost} data-native-readings="" className="flex flex-col gap-3 empty:hidden" />

        {!isNewView && energyLevel}

        {galvSection}
        {thermoSection}
        {isNewView && energyLevel}

        {(hairsTreatedApplies(chosenModel ?? block?.machine_profile_id ?? null) || draft.hairsTreated.trim() !== "") && (
        <label className="flex flex-col gap-1.5 md:max-w-[16rem]">
          <span className="text-sm font-medium">Hairs treated</span>
          <input
            type="number"
            inputMode="numeric"
            step="1"
            min={0}
            value={draft.hairsTreated}
            onChange={(e) => update("hairsTreated", e.target.value)}
            placeholder="500"
            className={READING_INPUT_CLS}
          />
        </label>
        )}
      </section>

      <label className="flex flex-col gap-1.5">
        {isNewView ? (
          <span className="text-sm font-medium">Minutes <span className="sr-only">performed (optional)</span></span>
        ) : (
          <span className="text-sm font-medium">Minutes performed (optional)</span>
        )}
        <input
          type="number"
          inputMode="numeric"
          step="1"
          min={0}
          max={MINUTES_MAX}
          value={draft.minutes}
          onChange={(e) => update("minutes", e.target.value)}
          className="max-w-[16rem] rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
        <span data-field-help="" className="text-xs text-neutral-500">
          Used for total treatment time if you track it.
        </span>
      </label>
      </div>

      {isNewView ? <NewViewStep n={3} title="Response & observations" optional /> : null}

      <div data-finding-row="numbing" className="flex flex-col gap-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        <span className="text-sm font-medium">Numbing</span>
        <div role="group" aria-label="Numbing" className="flex flex-wrap gap-2">
          {NUMBING_OPTIONS.map((opt) => {
            const selected = draft.numbingStatus === opt.value;
            return (
              <button
                key={opt.value || "not-recorded"}
                type="button"
                aria-pressed={selected}
                data-unset={opt.value === "" ? "" : undefined}
                onClick={() => update("numbingStatus", opt.value)}
                className={
                  selected
                    ? "rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
                    : "rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300"
                }
              >
                {isNewView ? NUMBING_SHORT[opt.value] : opt.label}
              </button>
            );
          })}
        </div>
        {draft.numbingStatus === "used" && (
          <label className="flex flex-col gap-1">
            <SectionLabel>
              Numbing notes (optional)
            </SectionLabel>
            <span data-grow={draft.numbingNotes} className="contents">
            <textarea
              rows={3}
              value={draft.numbingNotes}
              onChange={(e) => update("numbingNotes", e.target.value)}
              data-testid="numbing-notes"
              aria-describedby={numbingNotesHelpId}
              placeholder="Record the product or any relevant details"
              className="w-full min-h-[5rem] resize-y rounded-md border border-neutral-300 bg-white px-3 py-3 text-base leading-relaxed outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
            />
            </span>
            <span id={numbingNotesHelpId} data-field-help="" className="text-xs text-neutral-500">
              Record the product or any relevant details.
            </span>
          </label>
        )}
      </div>

      {isNewView ? [observationsSection, toleranceSection, notesSection] : [toleranceSection, observationsSection, notesSection]}

      {!isNewView && resumePanels}

      {!isNewView && problem}

      <div ref={saveRootRef} data-save-bar="" className="flex flex-wrap items-center gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        {isNewView && (
          <div data-save-message={saveState?.status === "unsaved" || saveState?.status === "saved" ? "short" : ""} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span data-testid="new-view-hint-save-row" className="min-w-0 text-sm font-medium">{barName}</span>
            {saveStatus ?? (emptyBlock && pressedEmpty ? (
              <p role="alert" data-testid="empty-block-message" className="text-sm text-fg">{emptyMessage}</p>
            ) : openedAfterSave && (
              <p role="status" className="text-sm text-fg-muted">Block saved. Ready for the next area.</p>
            ))}
            {problem}
          </div>
        )}
        {isNewView && cancelButton}
        {isNewView && !isEdit && onSavedAddAnother && (
          <button
            type="button"
            onClick={submitAndAddAnother}
            disabled={saveBlocked}
            data-testid="save-and-add-another"
            className="rounded-md border border-neutral-300 px-5 py-3 text-sm hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Save &amp; add another
          </button>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={saveBlocked}
          data-testid="save-treatment-area"
          className="rounded-md bg-neutral-900 px-5 py-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {pending ? "Saving…" : multiplexLoad === "loading" ? "Loading MultiPlex…" : "Save block"}
        </button>

        {!isNewView && cancelButton}
      </div>
    </div>
  );
}

const CONVERT_KEY_PLACEHOLDER = "replaced-by-the-server";
