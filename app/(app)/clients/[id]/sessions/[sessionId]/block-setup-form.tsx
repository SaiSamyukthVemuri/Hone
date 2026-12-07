"use client";

// Treatment-area editor for an electrolysis session.
//
// Session Logging Phase A: practitioner-facing language is "treatment
// area," not "block." The underlying schema (session_blocks) and the
// create/update server actions are unchanged. This is an area-first UI
// over the existing fields:
//   - Treatment area (primary_area / side / custom_area_detail, 0039) is
//     the section identity and comes first.
//   - block_name is NOT collected in this flow. New areas save with a
//     null block_name; legacy rows keep their block_name (we never send
//     it in the edit patch, so it's preserved).
//   - Minutes performed is optional: session_blocks.minutes_performed is
//     nullable and createSessionBlockAction defaults blank → null, so a
//     blank field saves as null (not 0).
//
// Dual mode: with `block` it edits that row via updateSessionBlockAction;
// without, it creates a new row via createSessionBlockAction. Both
// actions already accept every field used here, no action behavior
// change.

import { MULTIPLEX_CONVERT_UNKNOWN, MULTIPLEX_INPLACE_SUMMARY_BODY, MULTIPLEX_INPLACE_SUMMARY_TITLE } from "@/lib/machines/multiplex-convert";
import { convertAreaToMultiplexAction } from "./convert-multiplex-actions";
import type { PreviousVisitProbe } from "@/lib/sessions/previous-visit-probe";
import { Fragment, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SaveStatus } from "@/components/sessions/save-status";
import type { SaveState } from "@/lib/sessions/save-state";
import { useHeldBlockVersion } from "@/lib/sessions/use-held-block-version";
import { leaveDialogCopy } from "@/lib/sessions/leave-dialog-copy";
import { useUnsavedGuard } from "@/lib/sessions/use-unsaved-guard";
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
import type { ProbeLotSuggestions } from "@/lib/record-keeping/probe-lot-suggestion";
import { ProbeLotSelect } from "@/components/probe-lot-select";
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
  SessionBlockSide,
  SessionMode,
} from "@/lib/types/database";
import {
  isChipSelected,
  toggleFindingChip,
  resolveDisplayChips,
  mergeReactionIntoChips,
  MERGED_OBSERVATION_CHIPS,
} from "@/lib/observation-chips";
import { SelectedObservations } from "@/components/selected-observations";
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
  autoSelectHeld,
  type PendingSetupIdentity,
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

/**
 * SAVE VISIT: has this area nothing to save? A change in the draft, a machine the practitioner PICKED (`identityDirty`; a one-choice preselect
 * is display only and never counts), a shown error from the last attempt, or an unresolved create (its retry carries the same key) each mean there
 * is something to do. Pure so the terms are pinned directly.
 */
export function blockNothingToSave(s: { dirty: boolean; identityDirty: boolean; error: string | null; saveUnresolved: boolean }): boolean {
  return !s.dirty && !s.identityDirty && s.error === null && !s.saveUnresolved;
}

/** Whether the leave guard is armed: anything unsaved arms it, whether or not a request is in flight; only a CONFIRMED save releases it. */
export function leaveGuardArmed(dirty: boolean, saveConfirmed: boolean): boolean {
  return dirty && !saveConfirmed;
}

// The stored modality label that names MultiPlex under Thermolysis (APILUS_MODALITIES_BY_MODE.thermo).
const MULTIPLEX_MODALITY = "Multiplex";

const EDIT_SAVE_UNCONFIRMED =
  "The connection failed, so whether your changes were saved is not known. Your edits are still here: press Save to try again, or reload the page to see what is saved.";

const PRIMARY_AREA_MAX = 60;
const CUSTOM_AREA_DETAIL_MAX = 60;
const MINUTES_MAX = 1440;
const CREATE_REFUSED_AFTER_LOST_ANSWER =
  "This area may already be saved. Reload the page to see it before saving again.";

// Parses an optional numeric reading with range checks. Empty → null.
// Mirrors the server-side validation; the action re-validates regardless.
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

// Side options for paired anatomy. The DB CHECK (migration 0039) enforces
// the same five values plus NULL. UI displays a Title-case label but
// stores the canonical lowercase value. PR #162 moved the option list +
// label-lookup into lib/sessions/side-labels.ts so the read-only blocks
// view picks up the same wording (notably "bilateral" -> "Both sides"
// after Chloe's charting feedback). We re-export the alias here so the
// rest of this file (which references SIDE_OPTIONS in two render sites)
// continues to compile without a wider rename.
const SIDE_OPTIONS = SESSION_BLOCK_SIDE_OPTIONS;

type Props = {
  priorProbe?: PreviousVisitProbe | null;
  sessionId: string;
  clientId: string;
  // For "Copy settings from another area in this session" (create mode only).
  previousBlock: SessionBlockWithEntries | null;
  // PR #191: every saved treatment area in this session, in sort
  // order. Copy settings prefers the most recent area matching the
  // currently selected treatment area before falling back to the
  // last one.
  savedBlocks?: SessionBlockWithEntries[];
  // When present, the form edits this existing area instead of creating.
  block?: SessionBlock | null;
  // The block's first/primary entry, if any. In edit mode its readings seed
  // the form and are updated on save; entries 2..N are never touched here.
  firstEntry?: ElectrolysisEntry | null;
  /** The ids of the area's live passes at render (the switch to MultiPlex refuses if another tab added one since). */
  livePassIds?: string[];
  // Create-mode only: initial value for the treatment area, seeded from the
  // attached treatment plan's primary_area. UI defaulting only: fully
  // editable; never overrides the practitioner's choice on save.
  defaultPrimaryArea?: string | null;
  // Create-mode only (PR #203, migration 0084): sticky machine
  // frequency seeded from the practitioner's last-used value. UI
  // defaulting only; fully editable per treatment area.
  defaultMachineFrequency?: string | null;
  /** MultiPlex is offered to this studio, read with the page. Null = not offered. */
  multiplexOffer?: { deviceId: string } | null;
  /** HON-8: the MultiPlex route for an EXISTING area, used only by the in-place switch of a saved legacy area (see multiplexConvertOffer in session-blocks-view). */
  multiplexConvertOffer?: { deviceId: string } | null;
  // Feature A (reliability): most recent lot/batch per probe in this studio,
  // keyed by probe_key AND by normalized probe_label (free-text fallback), each
  // carrying its confirmed flag. The form auto-populates the lot field for the
  // selected probe (studio-scoped, never auto-confirmed), keyed match first,
  // label fallback second. Empty when there is nothing to suggest.
  probeLotSuggestions?: ProbeLotSuggestions;
  // Migration 0128 charting release: the studio's ACTIVE probe-lot inventory
  // (record_keeping_sterile_items probe rows) powering the searchable selector.
  // Manual entry always stays available; expired lots are still selectable but
  // flagged. Empty = the selector shows the "No active probe lots found" state.
  probeLotInventory?: ProbeLotOption[];
  // Migration 0128: the block's structured areas on edit (empty for legacy /
  // create). Seeds the multi-area editor; the read path falls back to
  // primary_area + side when empty.
  initialAreas?: BlockArea[];
  onCancel: () => void;
  // OPT-IN retained state (components/charting-state-provider.tsx). Absent = exactly the previous
  // behaviour: every value below is plain component state.
  // WHAT IS RETAINED so far: the draft, the machine kind and the dirty baseline (`:draft`, `:machineKind`, `:baseline`).
  // NOT yet retained: the native machine panel's own settings, the machine identity pick and the probe-lot provenance.
  // A view that opts in must retain those too before it ships, or a switch would drop them. Drop every key of an editor
  // with `useDiscardRetained()(retainKey)` on cancel and after a confirmed save.
  retainKey?: string;
};

type Draft = {
  mode: string;
  apilusModality: string;
  energyLevel: string;
  // Session Logging Phase B: a single structured probe catalog key
  // (lib/probes.ts). Empty string = no probe. Replaces the old flat
  // probeType / probeSize dropdowns.
  probeKey: string;
  probeLotNumber: string;
  machineFrequency: string;
  minutes: string;
  // Treatment area (0039, legacy). Retained for copy/back-compat but the UI now
  // drives the structured `areas` set (migration 0128) below.
  primaryArea: string;
  side: string; // SessionBlockSide | ""
  customAreaDetail: string;
  // Multi-area (0128): the areas treated with these settings, each with its own
  // laterality. This is the authoritative area input the form submits.
  areas: BlockArea[];
  // One-page charting: the first entry's readings, captured on the same
  // page and saved with the treatment area (no second form). Phase 3 splits
  // the readings into thermolysis and galvanic so blend records both.
  thermolysisIntensityPercent: string;
  thermolysisDurationSeconds: string;
  galvanicMa: string;
  galvanicDurationSeconds: string;
  // galvanic_intensity_percent is a retired reading, no longer captured, edited,
  // hydrated, or sent by this form. Historical values are preserved server-side
  // (the update omits the column); new entries always store NULL.
  unitsOfLye: string;
  pulseCount: string;
  pulseDelay: string;
  hairsTreated: string;
  comments: string;
  // Migration 0108: structured observation chips (canonical labels). Selection
  // is explicit state here, NOT re-derived from `comments`, so a selected chip
  // can never silently disappear. Free-text lives in `comments` above.
  observationChips: string[];
  // PR #190 (migration 0082): structured client response. All optional.
  // toleranceRating is "" or "1".."5"; reactionType is "" or an
  // allowlisted value from lib/sessions/clinical-response.ts.
  toleranceRating: string;
  reactionType: string;
  reactionNotes: string;
  cautionForNextSession: boolean;
  cautionNote: string;
  // PR #279 (migration 0095). numbingStatus is "" (Not recorded), "none", or
  // "used". probeLotConfirmed records that the practitioner confirmed the lot.
  numbingStatus: string;
  // 0156: optional free-text numbing note. Held in draft even while the status
  // is toggled away from "used" (so toggling back restores it); the server
  // stores it only when the saved status is "used".
  numbingNotes: string;
  probeLotConfirmed: boolean;
  // Migration 0155: the linked sterile-inventory item id when the lot was chosen
  // from inventory; null = manual/unlinked. The saved probe_lot_number is still
  // the authoritative snapshot.
  probeInventoryItemId: string | null;
};

const EMPTY: Draft = {
  mode: "",
  apilusModality: "",
  energyLevel: "",
  probeKey: "",
  probeLotNumber: "",
  machineFrequency: "",
  minutes: "",
  primaryArea: "",
  side: "",
  customAreaDetail: "",
  areas: [],
  thermolysisIntensityPercent: "",
  thermolysisDurationSeconds: "",
  galvanicMa: "",
  galvanicDurationSeconds: "",
  unitsOfLye: "",
  pulseCount: String(PULSE_COUNT_DEFAULT),
  pulseDelay: String(PULSE_DELAY_DEFAULT),
  hairsTreated: "",
  comments: "",
  observationChips: [],
  toleranceRating: "",
  reactionType: "",
  reactionNotes: "",
  cautionForNextSession: false,
  cautionNote: "",
  numbingStatus: "",
  numbingNotes: "",
  probeLotConfirmed: false,
  probeInventoryItemId: null,
};

function initialDraft(
  block: SessionBlock | null | undefined,
  firstEntry: ElectrolysisEntry | null | undefined,
  defaultPrimaryArea: string | null | undefined,
  defaultMachineFrequency?: string | null,
  initialAreas?: BlockArea[],
): Draft {
  // Create mode: start blank, but seed the treatment area from the attached
  // plan when provided, and the machine frequency from the practitioner's
  // sticky last-used default (PR #203, migration 0084). Both editable;
  // never forced.
  if (!block) {
    const seed = defaultPrimaryArea?.trim() || "";
    return {
      ...EMPTY,
      primaryArea: seed,
      areas: seed ? [{ area: seed, laterality: "not_applicable" }] : [],
      machineFrequency: defaultMachineFrequency?.trim() || "",
    };
  }
  // Migration 0108: seed structured observation chips. New rows carry
  // observation_chips directly; legacy rows (empty chips) are hydrated from
  // `comments` NON-destructively, matched chip tokens become chips, everything
  // else stays as free-text, so editing an old record shows chips reliably and
  // never double-displays them. The stored row is untouched until the
  // practitioner saves.
  // Chip-loading fix: seed the SAME way the entry-row renders: via the single
  // resolveDisplayChips contract. Structured chips preload directly; a LEGACY
  // entry (empty observation_chips) hydrates its chips out of `comments` so
  // reopening an old treatment area shows them as SELECTED controls, with the
  // remaining free-text as the note. Stored data is untouched until save.
  const hydrated = (() => {
    const r = resolveDisplayChips(firstEntry?.observation_chips, firstEntry?.comments);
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
    // Multi-area (0128): structured child rows take precedence; a legacy block
    // (no child rows) falls back to primary_area + side as a single area.
    areas: resolveBlockAreas(initialAreas ?? [], {
      primary_area: block.primary_area,
      side: block.side,
    }),
    primaryArea: block.primary_area ?? "",
    side: block.side ?? "",
    customAreaDetail: block.custom_area_detail ?? "",
    // Seed readings from the first entry if present; otherwise blank (and
    // pulse defaults to 1, matching a fresh pass).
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
    // galvanic_intensity_percent is retired: NOT hydrated into the draft. The
    // stored historical value stays untouched in the DB (the update omits the
    // column), so editing a legacy galvanic entry preserves it server-side.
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
    // Charting unification: fold a legacy reaction_type into the ONE merged chip
    // selection (shown as a selected chip). On save it migrates into
    // observation_chips and reaction_type is cleared: the value is preserved,
    // never a separate row.
    observationChips: mergeReactionIntoChips(hydrated.chips, block.reaction_type),
    // PR #190: round-trip the stored response so an edit save that
    // never touches the section preserves it unchanged.
    toleranceRating:
      block.tolerance_rating != null ? String(block.tolerance_rating) : "",
    // Keep the ORIGINAL legacy reaction_type so save can preserve it while its
    // equivalent chip stays selected, and clear it ONLY if the practitioner
    // deselects that reaction. Its label is folded into observationChips above
    // for display. Never edited directly.
    reactionType: block.reaction_type ?? "",
    reactionNotes: block.reaction_notes ?? "",
    cautionForNextSession: block.caution_for_next_session ?? false,
    cautionNote: block.caution_note ?? "",
    // PR #279 (migration 0095): round-trip numbing + lot confirmation.
    numbingStatus: block.numbing_status ?? "",
    numbingNotes: block.numbing_notes ?? "",
    probeLotConfirmed: block.probe_lot_confirmed ?? false,
    probeInventoryItemId: block.probe_inventory_item_id ?? null,
  };
}

// Where the value in the lot/batch field came from. The resolver kinds are
// auto-fill provenance; "manual" is a value the practitioner typed (or a manual
// lot on a saved block being edited); "copied" is one carried in by "Copy
// settings from another area in this session".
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
  multiplexConvertOffer = null,
  priorProbe,
  probeLotSuggestions = { byKey: {}, byLabel: {} },
  probeLotInventory = [],
  initialAreas,
  onCancel,
  retainKey,
}: Props) {
  const isEdit = !!block;
  const isNewView = useChartingView() === "new";
  const [draft, setDraftRaw] = useRetainedState<Draft>(retainKey ? `${retainKey}:draft` : null, () =>
    initialDraft(block, firstEntry, defaultPrimaryArea, defaultMachineFrequency, initialAreas),
  );
  // WHICH KIND OF MACHINE IS IN FORCE, so only that machine's fields show.
  // Opened from the area's SAVED identity (migration 0301), never inferred:
  // an area with no saved identity is "none", and "none" keeps the existing
  // charting fields exactly as they were.
  const [machineKind, setMachineKind] = useRetainedState<"none" | "legacy" | "native">(
    retainKey ? `${retainKey}:machineKind` : null,
    block?.studio_machine_id ? "native" : block?.machine_profile_id ? "legacy" : "none",
  );
  // A NEW area carries the chosen machine into its Save (one transaction).
  const identityDraftRef = useRef<{
    deviceId: string | null;
    modeKey: string | null;
    profileId: string | null;
  } | null>(null);
  const draftRegistry = useDraftRegistryState();
  const [identityDirty, setIdentityDirty] = useState(false);
  // The unit the NEW area's draft is bound to (reported by the panel), so a Mode pill never outlives the machine it describes.
  const [draftDeviceId, setDraftDeviceId] = useState<string | null>(null);
  useReportDraft({ draft: identityDirty, unresolved: false }, draftRegistry.api);
  // An EXISTING area that already holds legacy readings is never switched to a
  // native machine: that would leave two machines' settings on one area, or
  // overwrite the first. The choice is refused and a new area is the way.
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
        firstEntry?.units_of_lye != null),
  );
  // THE ONE OWNER of the MultiPlex load/apply state (lib/machines/multiplex-load.ts), declared here because convert mode follows the practitioner's CHOICE.
  const [multiplexState, dispatchMultiplex] = useReducer(multiplexLoadStep, MULTIPLEX_LOAD_INITIAL);
  const multiplexStateRef = useRef(multiplexState);
  multiplexStateRef.current = multiplexState;
  // HON-8: A SAVED AREA THAT HAS NO MACHINE IDENTITY (the whole-session copy writes one) IS SWITCHED TO MULTIPLEX IN PLACE when the MultiPlex route is offered. Narrow on purpose:
  // a saved NATIVE area is never eligible, and an area whose route is not offered keeps today's behaviour.
  // CONVERT MODE FOLLOWS THE CHOICE, NEVER THE AREA. Until MultiPlex is chosen (Modality -> MultiPlex) the panel is the ordinary saved-area panel with the block id: it
  // records a legacy machine model on the saved area at once, refuses a native pick on an area holding legacy readings (0310), and shows why. Only while MultiPlex is chosen
  // is the panel in create mode (nothing written on a pick; Save converts), with every other native machine disabled. Switching back returns to the saved-area panel.
  const identityless = Boolean(block) && !block?.machine_profile_id && !block?.studio_machine_id && multiplexConvertOffer !== null;
  const convertEligible = identityless && multiplexState.phase !== "off";
  // The form behaves as a NEW area for the MultiPlex choice (nothing is written on a pick; the one Save carries identity and readings).
  const createLike = !block || convertEligible;
  // Once MultiPlex has been chosen on this saved area, leaving it must NOT let the remounted saved-area panel auto-select the machine the choice just remembered (that would
  // hide the legacy fields and the Modality control the practitioner is going back to). Auto-selection stays held for the rest of this edit.
  const [convertEntered, setConvertEntered] = useState(false);
  // The MultiPlex readings typed in convert mode live HERE, not in the panel: leaving MultiPlex (another mode) remounts the panel, and choosing MultiPlex again must find them.
  const convertParkStore = useRef(new Map<string, ParkedSettingDraft>());
  useEffect(() => {
    if (convertEligible) setConvertEntered(true);
  }, [convertEligible]);
  // The dirty baseline (set on first render, below). Declared here so the native switch can rebase it.
  // RETAINED WITH THE DRAFT: the baseline the draft is compared against. Rebuilding it from a restored draft
  // would make an edited draft look saved (no "Unsaved", no leave guard), so with a retainKey the ORIGINAL baseline
  // is kept alongside the draft and read back on remount.
  const [retainedBaseline, setRetainedBaseline] = useRetainedState<string | null>(
    retainKey ? `${retainKey}:baseline` : null,
    null,
  );
  const initialDraftJson = useRef<string | null>(retainedBaseline);
  // The FROZEN setter, reached through a ref because it is declared further
  // down and this callback has to keep one identity.
  const setDraftRef = useRef<(u: (d: Draft) => Draft) => void>(() => undefined);
  const parkedLegacyRef = useRef<Pick<Draft, "mode" | "apilusModality" | "energyLevel" | "machineFrequency" | "thermolysisIntensityPercent" | "thermolysisDurationSeconds" | "galvanicMa" | "galvanicDurationSeconds" | "unitsOfLye" | "pulseCount" | "pulseDelay"> | null>(null);
  const onKindChange = useCallback(
    (kind: "none" | "legacy" | "native") => {
      if (kind === "native" && legacyDataLocked && !convertEligible) return;
      setMachineKind(kind);
      // WHENEVER THE LEGACY FIELDS BECOME EDITABLE AGAIN, by ANY route (the existing xCell, or no machine chosen), the parked snapshot is CONSUMED into
      // the draft and dropped. Left parked it would be restored later OVER whatever she typed in between (Codex, #1790).
      if (kind !== "native" && parkedLegacyRef.current) {
        const back = parkedLegacyRef.current;
        parkedLegacyRef.current = null;
        setDraftRef.current((d) => ({ ...d, ...back }));
      }
      if (kind === "native") {
        // Switching never mixes settings: the overlapping legacy fields are
        // cleared with the switch, and the area saves them as NOT RECORDED.
        // PARKED, NOT DESTROYED: what she had typed under the existing workflow (mode, frequency, readings) is kept in memory and
        // comes back exactly if she returns to the existing workflow in this open area. Never stored, never saved under a native machine.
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
        // REBASE THE DIRTY BASELINE: the switch is not the practitioner's edit. An automatically resolved
        // machine clears a prefilled studio-default frequency, and comparing against the pre-switch draft showed "Unsaved"
        // (and a leave prompt) on an untouched form.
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
      // NOT WHILE A CREATE IS UNRESOLVED: the attempt's identity is snapshotted, and a remembered machine
      // auto-resolving in a panel opened afterwards must not become the live draft the retry could read.
      if (createAttemptRef.current !== null) return;
      identityDraftRef.current = choice;
      setDraftDeviceId(choice?.deviceId ?? null);
      // Only a pick the practitioner made counts as an unsaved edit.
      if (explicit) setIdentityDirty(choice !== null);
    },
    [],
  );
  // MULTIPLEX IN THE ONE MODE CONTROL. The panel reports the xCell Pur unit only when the contract row is published and a unit exists.
  // Picking MultiPlex under the existing xCell choice binds a NEW area to that unit when it is saved; the mode is then frozen with the
  // area. A saved area is recognised by its stored unit, never by a control.
  const [multiplexReadingsHost, setMultiplexReadingsHost] = useState<HTMLDivElement | null>(null);
  const [multiplexRoute, setMultiplexRoute] = useState<{ deviceId: string } | null>(multiplexOffer ?? (identityless ? multiplexConvertOffer : null));
  // THE ONE OWNER of the MultiPlex load/apply state (lib/machines/multiplex-load.ts). The panel executes and reports back under a token; nothing
  // else keeps a copy. Save and Save visit read the same derived `multiplexLoad`.
  const multiplexRequest = useMemo(
    () => (multiplexState.seq > 0 ? { seq: multiplexState.seq, want: multiplexState.want } : null),
    [multiplexState.seq, multiplexState.want],
  );
  const multiplexLoad: "loading" | "failed" | null =
    multiplexSaveGate(multiplexState) === "held" ? "loading" : multiplexSaveGate(multiplexState) === "refused" ? "failed" : null;
  // The token a load answer must carry while loading, else null.
  const multiplexLoadToken = multiplexState.phase === "loading" ? multiplexState.seq : null;
  // A Save visit pressed while MultiPlex was loading or failed leaves its reason on the section for THAT token only (derived, never cleared by hand).
  const [visitNoticeSeq, setVisitNoticeSeq] = useState<number | null>(null);
  const multiplexNotice =
    visitNoticeSeq !== null && visitNoticeSeq === multiplexState.seq
      ? multiplexState.phase === "loading"
        ? MULTIPLEX_LOADING_MESSAGE
        : multiplexState.phase === "failed"
          ? MULTIPLEX_LOAD_FAILED_MESSAGE
          : null
      : null;
  // THE PANEL IS PRESENT, observed here so an unmount mid-load ends in `failed`, never in `loading` forever. React StrictMode runs an effect cleanup and its
  // setup back to back in one commit, so absence is judged one microtask later: a remount in the same commit never reports it.
  const multiplexPanelPresentRef = useRef(true);
  const onMultiplexPanelPresence = useCallback((present: boolean) => {
    multiplexPanelPresentRef.current = present;
    if (present) return;
    queueMicrotask(() => {
      const st = multiplexStateRef.current;
      if (!multiplexPanelPresentRef.current && st.phase === "loading") dispatchMultiplex({ t: "panelGone", token: st.seq });
    });
  }, []);
  // THE SAVED MACHINE FOLLOWS THE PANEL'S WRITES (Codex P2): once a machine change is written, the panel's own written identity is the
  // record, not the block prop this form first rendered with. `undefined` = nothing written yet, so the prop still stands.
  const [writtenDeviceId, setWrittenDeviceId] = useState<string | null | undefined>(undefined);
  const savedDeviceId = writtenDeviceId !== undefined ? writtenDeviceId : (block?.studio_machine_id ?? null);
  const multiplexSaved = Boolean(savedDeviceId && multiplexRoute && savedDeviceId === multiplexRoute.deviceId);
  const multiplexSelected =
    multiplexSaved || (createLike && machineKind === "native" && multiplexRoute !== null && draftDeviceId === multiplexRoute.deviceId);
  // Offered on a NEW area under the existing xCell choice. An area holding legacy values never switches (today's refusal stays).
  const multiplexOffered =
    multiplexSaved || (multiplexRoute !== null && (!legacyDataLocked || convertEligible) && createLike && (machineKind === "legacy" || machineKind === "none" || multiplexSelected));
  const showModeControl = machineKind !== "native" || multiplexSelected;
  // An area an older version saved with the plain MultiPlex LABEL already says MultiPlex in its Modality, so there is no change event to wait for: open it on the
  // MultiPlex fields (still nothing written; Save performs the switch, switching back restores the label). Gated on ELIGIBILITY, never on the load phase: the phase starts "off", so
  // gating on convert mode would never start the load.
  const labelOnlyAutoSelected = useRef(false);
  // TRUE while the form is open on MultiPlex ONLY because the saved label said so (the practitioner has not chosen it). Such a form converts on Save only once a MultiPlex reading was
  // entered; a Save with only unrelated edits is the ordinary edit and keeps the label. Any explicit Modality choice clears it.
  const [labelOnlyOpen, setLabelOnlyOpen] = useState(false);
  useEffect(() => {
    if (labelOnlyAutoSelected.current || !identityless || multiplexRoute === null || multiplexSelected) return;
    if (block?.apilus_modality !== MULTIPLEX_MODALITY) return;
    labelOnlyAutoSelected.current = true;
    setLabelOnlyOpen(true);
    dispatchMultiplex({ t: "select" });
  }, [identityless, multiplexRoute, multiplexSelected, block?.apilus_modality]);
  // The Mode controls are held with every other identity control (Codex P1): while this form's save or the panel's identity write is
  // pending or unresolved, no click may start or undo a MultiPlex choice. `draftFrozen` and `identityWritePending` are declared below.
  const showLegacyFields = machineKind !== "native";
  // A lot/batch belongs to ONE probe. Provenance is therefore tracked PER PROBE
  // rather than as a global "has she edited it?" boolean.
  //
  // The global boolean was wrong in a way that matters clinically: once she
  // typed a lot for a Sterex F4, the flag latched true forever, so selecting a
  // DIFFERENT probe left the F4 lot sitting under it. The record then claimed a
  // lot that was never used on that probe. `lotOwnerProbeKey` is the probe the
  // current lot value belongs to; when the selected probe moves away from it,
  // the previous probe's value, inventory link and provenance are all dropped
  // and the resolver runs fresh for the newly selected probe.
  const [lotOwnerProbeKey, setLotOwnerProbeKey] = useState<string>(
    () => draft.probeKey,
  );
  const [error, setError] = useState<string | null>(null);
  /**
   * The machine settings the panel is collecting, in CREATE mode only.
   *
   * HELD HERE BECAUSE THIS FORM'S SAVE CARRIES THEM. With no block there is
   * nothing to record against, so the panel cannot save them itself - and
   * `create_block_with_initial_setup` writes the area and the settings in one
   * transaction, so there is exactly one Save for both.
   *
   * `blocking` is non-null when the draft is half-finished - a group with
   * some values and a missing required field, or two groups claiming the same
   * probe - and `submit` refuses rather than discarding her numbers.
   */
  /**
   * An initial save whose answer was lost.
   *
   * RETRYABLE NOW, and it was not when this state was added: 0223's create
   * claim anchors the retry key to the SESSION, so pressing Save again returns
   * the original area instead of creating a second one. The flag survives
   * because it still has a job - it keeps the key alive across attempts and
   * puts the instruction on screen. See `INITIAL_SAVE_UNRESOLVED`.
   */
  /**
   * THE OPEN SAVE THIS PAGE LOAD IS RESUMING, read from the URL exactly once.
   *
   * `syncAreaOperationParam` writes through `history.replaceState`, which
   * deliberately does NOT notify the router — so `useSearchParams()` never
   * reports our own writes back, and re-reading it later would be reading a
   * stale value. Held in state so it is the value this mount resumed from,
   * whatever the address bar says afterwards.
   *
   * AND THAT IS WHY IT READS `readAreaOperationIdAtMount` AND NOT
   * `useSearchParams()` (found by journey (ii) on #922). The comment above
   * was right about the WRITE and wrong about this READ: reading the router's
   * params here reported the value from the last real NAVIGATION, so after a
   * reload carrying `area_op=A` every later mount resumed A no matter how
   * many times it had since been released or replaced. The address bar is the
   * one surface; the helper consults the router only on the server, where
   * there is no address bar and its params are the request's own.
   *
   * ONLY AN ID WE MINTED: `readAreaOperationId` returns null for anything
   * missing, malformed, repeated or not v4-shaped, and a null simply mints a
   * fresh one. Honouring a value we did not mint could have 0223 hand her
   * ANOTHER save's treatment area, which is far worse than one extra area.
   *
   * AND ONLY IN CREATE MODE (Codex, #922 4305312335). This component is
   * dual-mode: the same file renders the EDIT form for an existing area. With
   * a stale `area_op` still in the URL, opening Edit consumed the create
   * operation's key, froze her edits and disabled Cancel — and the edit
   * success path never cleared the parameter, so every subsequent edit stayed
   * poisoned until she navigated away. An edit is not that save, so in edit
   * mode this reads nothing and touches nothing: a genuine unresolved create's
   * key has to survive her editing something else.
   */
  const router = useRouter();
  // HON-8: a SAVED legacy area switches to MultiPlex IN PLACE (see `convertEligible`). Nothing is written on selection; Save performs the switch. `convertGeneration` is
  // the key generation the server named after an area it made was deleted (a fresh attempt); `convertNotice` is a line the practitioner must read before moving on.
  const [convertGeneration, setConvertGeneration] = useState(0);
  // The VERSION of the MultiPlex area an earlier press made (from a partial answer). The next press sends it so an edit made since is applied instead of refused.
  const [replacementToken, setReplacementToken] = useState<string | null>(null);
  const [convertNotice, setConvertNotice] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const [resumedSaveKey] = useState<string | null>(() =>
    isEdit ? null : readAreaOperationIdAtMount(searchParams),
  );

  /**
   * An initial save whose answer was lost.
   *
   * RETRYABLE NOW, and it was not when this state was added: 0223's create
   * claim anchors the retry key to the SESSION, so pressing Save again returns
   * the original area instead of creating a second one. The flag survives
   * because it still has a job - it keeps the key alive across attempts and
   * puts the instruction on screen. See `INITIAL_SAVE_UNRESOLVED`.
   *
   * IT IS NOT SEEDED FROM THE URL, and an earlier spelling of this change
   * made that mistake (Codex, #922 4305312331). Seeding it true on a resumed
   * key froze a draft that had just been initialised from FRESH DEFAULTS, so
   * the practitioner could not reconstruct the original payload — and the key
   * only reaches `create_block_with_initial_setup` inside `initialSetup`, so
   * saving with that empty draft sent NO key, took the ordinary create path,
   * and made the very duplicate the mechanism exists to prevent.
   *
   * A reload does not resume a RETRY. It resumes a QUESTION — "did my save
   * commit?" — and `resolvedResume` below answers it by reading the claim
   * instead of asking her to re-enter anything.
   */
  const [saveUnresolved, setSaveUnresolved] = useState(false);

  /**
   * THE ANSWER TO THE RESUMED SAVE'S QUESTION, or null while it is unknown.
   *
   *   * `checking` — the claim read is in flight. Save is held, because
   *     committing a second save before the answer lands is the one thing
   *     this must not allow.
   *   * `saved` — the claim exists: the first attempt DID commit. She is told
   *     so, the parameter is cleared, and nothing is re-entered.
   *   * `absent` — no claim: nothing committed. The key is adopted so another
   *     reload is still reconcilable, and she saves normally.
   *   * `unknown` — the read itself failed. It FAILS SAFE: it does not claim
   *     the save completed and does not silently permit a duplicate. She
   *     keeps the "check the chart before saving again" instruction and the
   *     choice.
   */
  const [resume, setResume] = useState<
    | { state: "idle" }
    | { state: "checking" }
    | { state: "saved"; blockId: string }
    | { state: "absent" }
    | { state: "unknown" }
  >(() => (resumedSaveKey === null ? { state: "idle" } : { state: "checking" }));

  // DECLARED ABOVE `resumeOwnsKey`, WHICH READS IT. The ownership rule ends
  // when she starts a new area (Codex, #922 4307763147), so the choice has to
  // exist by then - and TypeScript says so rather than leaving it to reading
  // order.
  /**
   * WHAT SHE DECIDED ABOUT AN UNSETTLED EARLIER SAVE, or null while unasked.
   *
   * WHY THERE IS A CHOICE AT ALL (ops01's ruling on #922 4307515255). The
   * retained key is what lets a resumed save be ABSORBED instead of
   * duplicated - and absorption is only correct if this really is the same
   * save. If she has come back to create a genuinely SECOND area with the
   * same values, absorbing it suppresses an area she meant to make. Sam's
   * standing requirement is that recovery must preserve the ability to create
   * an identical second area deliberately, so the ambiguity is resolved by
   * ASKING rather than by guessing from the values.
   *
   * NOTHING HERE ASKS HER TO CHANGE A CLINICAL VALUE to get a second area,
   * which is the rule this exists to honour.
   *
   * ONLY MEANINGFUL WHILE THE ANSWER IS UNSETTLED. `saved` is settled and
   * closes the form; `idle` is the ordinary non-resumed form.
   */
  const [resumeChoice, setResumeChoice] = useState<null | "resume" | "new">(
    null,
  );
  const resumeUnsettled =
    resume.state === "absent" || resume.state === "unknown";
  /** The choice is open: unsettled, and not yet answered. */
  const resumeChoicePending = resumeUnsettled && resumeChoice === null;

  /**
   * THE RESUMED OPERATION STILL OWNS THE KEY, and nothing else may discard it.
   *
   * True while the claim read is in flight, and true when it FAILED — because
   * an unanswerable question is not a settled one. Last round adopted the key
   * on a failed read precisely so a later save could not silently duplicate an
   * operation that may have committed, and then two paths undid that:
   *
   *   * entering any machine reading fires `onSettingDraftChanged`, whose drop
   *     rule saw an ordinary completed draft change and cleared the key — so
   *     the reconstructed save minted a fresh uuid, bypassed the claim, and
   *     duplicated if the original had committed (4305431332, P1);
   *   * Cancel was live while the lookup was still in flight, and clearing the
   *     parameter discarded the answer before it arrived, leaving the next Add
   *     with nothing to reconcile against (4305431336).
   *
   * So the ownership is named once here and both paths defer to it, rather
   * than each re-deriving which states count as open.
   *
   * AND "ABSENT" IS NOT SETTLED EITHER (Codex, #922 4305501015, P1).
   * `create_block_with_initial_setup` takes its advisory lock BEFORE looking
   * for a claim and inserts the claim at the very END
   * (0223: `pg_advisory_xact_lock` then the lookup; the insert ~140 lines
   * later). The reconciliation read does not hold that lock, so a reload
   * landing while the original transaction is still committing sees NO ROW for
   * a save that is about to succeed. Treating that as settled let the next
   * keystroke clear the key, and the retry then minted a fresh uuid and
   * duplicated the area the moment the first transaction committed.
   *
   * SO THE KEY IS OWNED FOR THE WHOLE LIFE OF A RESUMED OPERATION, and the
   * only state that releases it is `saved` — the one answer that is
   * positively true, and the one where the form closes anyway. `idle` is the
   * ordinary non-resumed form, where a changed draft still mints a new key as
   * it always did.
   *
   * KEEPING THE KEY IS SAFE IN EVERY BRANCH, which is why this is the whole
   * fix and no lock is needed on the read. If the original committed and her
   * reconstruction differs, 0223 refuses the reused key and SAYS so; if it
   * matches, the save is absorbed and she gets the original area; if the
   * original never committed, the key is unused and the save proceeds. A
   * fresh key is the only option that duplicates silently.
   */
  const resumeOwnsKey =
    resume.state !== "idle" &&
    resume.state !== "saved" &&
    // AND NOT ONCE SHE HAS STARTED A NEW AREA (Codex, #922 4307763147).
    //
    // THE DEFECT. `chooseStartNew` released the retained key, but the resumed
    // operation still OWNED the key slot - so the fresh key minted for the new
    // area inherited that protection and survived Cancel after a definitive
    // error. The next Add then resumed an operation that had already been
    // abandoned, which is the trap 4305701038 reported from the other side.
    //
    // "START NEW" IS A SETTLED ANSWER. She has told us this is not the earlier
    // save, so the earlier save's claim on the key ends there - and the new
    // one is an ordinary mint, with the ordinary rules.
    resumeChoice !== "new";


  /**
   * A REVISION save inside the machine panel has an unknown outcome.
   *
   * SEPARATE FROM `saveUnresolved`, which is THIS form's own create-mode
   * save. They are owned by different components and either can be true
   * alone; merging them would make clearing one clear the other. They are
   * combined only where a control has to be frozen.
   */
  // ONE REGISTRY for every unsaved machine owner on this form (draft-registry.tsx): the reading entry and the create form's settings draft
  // write their LEVELS into it and remove themselves on unmount; "unsaved" and "a save is unresolved" are derived from it, so nothing here
  // sets them by hand. The picked-but-unwritten machine (`identityDirty`) is reported into the same registry below.
  const revisionUnresolved = draftRegistry.view.anyUnresolved;
  // A saved area's machine choice is being written; the block save waits.
  const [identityWritePending, setIdentityWritePending] = useState(false);

  /**
   * WHILE THE INITIAL SAVE'S OUTCOME IS UNKNOWN, ITS PAYLOAD IS FROZEN.
   *
   * `create_block_with_initial_setup` binds the retry key to a digest of the
   * WHOLE payload - all 27 parameters - so the preserved key only makes the
   * retry safe while the thing being retried is identical. Editing any field
   * first turns a committed first attempt's safe retry into a mismatch
   * refusal, which leaves her unable to recover the original result and
   * pushes toward cancel-and-recreate: a duplicate area
   * (Codex, #860 4296029608).
   *
   * FROZEN AT THE SETTER, not control by control. This form has five
   * user-driven writers across 1,700 lines and more fields than any of them
   * touches; disabling inputs one at a time is a list that goes stale the
   * next time a field is added, and a missed one is a duplicated clinical
   * record. Shadowing the setter makes the payload immutable no matter which
   * control is wired, and the controls are disabled as well so the screen
   * says what is happening rather than silently ignoring her.
   *
   * The SAVE button stays live: pressing it again, unchanged, is the whole
   * recovery.
   */
  const [pending, startTransition] = useTransition();
  /**
   * THE FREEZE COVERS THE REQUEST ITSELF, NOT ONLY ITS AFTERMATH
   * (Codex, #860 4305022475).
   *
   * `saveUnresolved` alone starts the freeze when the answer comes back, and
   * the whole payload — `attachedSetup` and every other action input — was
   * snapshotted before `startTransition`. So an edit made during a slow save
   * was already outside the thing being saved: a success discarded it
   * silently and showed a confirmation for values she had changed, and a lost
   * response retried the retained key with the NEW payload, which the create
   * claim refuses as a digest mismatch.
   *
   * `pending` is why the transition is declared here rather than beside the
   * other submit state below.
   */
  const draftFrozen = pending || saveUnresolved;

  /**
   * CLOSING THE FORM ABANDONS THE OPEN SAVE, so the parameter goes with it
   * (Codex, #922 4305312340).
   *
   * A definitive server error leaves `saveUnresolved` false and Cancel
   * enabled, and Cancel unmounted the form without going through the syncing
   * setter — so `area_op` stayed in the URL and the next Add treated an
   * abandoned attempt as an open save. Every exit routes through here, which
   * is the same reason the key is mirrored at its setter rather than at its
   * call sites.
   *
   * IN EDIT MODE IT CLEARS NOTHING, because the parameter is not this form's:
   * a genuine unresolved create must survive her editing another area.
   */
  const closeForm = () => {
    // IN EDIT MODE the parameter is not this form's to discard.
    //
    // OTHERWISE CLOSING IS AN EXPLICIT ABANDONMENT and it clears the key
    // (Codex, #922 4305701038). The previous round preserved it whenever the
    // resumed operation still owned it, and that turned my own instruction
    // into a trap: the on-screen line tells her to close the form when the
    // settings did not survive the reload, and closing then left `area_op`
    // behind — so EVERY later Add resumed the abandoned operation, re-ran the
    // lookup, and `resumedNeedsSettings` blocked an ordinary settings-free
    // save. There was no way back to a fresh area short of editing the URL.
    //
    // SETTLED STATES CLEAR IT; UNSETTLED STATES KEEP IT (Codex, #922
    // 4307515255, and ops01's scoped ruling).
    //
    // `checking` was the only exception, and that was too narrow. `absent` is
    // not settled either: `create_block_with_initial_setup` takes its
    // advisory lock BEFORE looking for a claim and writes the claim at the
    // very END, and the reconciliation read holds no lock - so a read landing
    // mid-commit sees NO ROW for a save that is about to succeed. Clearing on
    // that answer discarded the only identity that could absorb the original,
    // and a later Add then duplicated the area once the first transaction
    // committed. `unknown` is unsettled by definition.
    //
    // SO THIS DEFERS TO `resumeOwnsKey`, which the comment on that constant
    // already claimed both paths did. They did not: that one governed the
    // draft-change drop rule while this kept its own narrower test, and the
    // gap between them was the defect.
    //
    // AND KEEPING THE KEY IS NOT THE WHOLE ANSWER. A key kept silently would
    // make a later Add whose values happen to match the abandoned save get
    // ABSORBED, which suppresses an intentionally identical second area -
    // Sam's standing requirement is that recovery preserve the ability to
    // make one deliberately. So the next Add does not resume silently: it
    // ASKS. See `resumeChoice` below.
    // A completed lookup may belong to an older operation than the URL now
    // carries. Closing its banner only retires that form's own identity.
    if (!isEdit && !resumeOwnsKey) {
      clearAreaOperationParamIfOwned(resume.state === "saved" ? resumedSaveKey : pendingSaveKey);
    }
    onCancel();
  };

  /**
   * RESUME: keep the retained key, so the original is absorbed or refused
   * rather than duplicated. A settings-free resume still carries it, through
   * `create_block_with_initial_setup` with null groups - which 0223 declares
   * a valid save and for which it still writes the claim.
   */
  const chooseResume = () => {
    setResumeChoice("resume");
    adoptResumedKey();
  };

  /**
   * START NEW: a fresh key, and the retained one is released.
   *
   * THIS IS THE ANSWER THAT PRESERVES INTENT. She is telling us this is not
   * the earlier save, so it must not be absorbed by it - and a fresh key is
   * exactly what makes an identical second area possible without touching a
   * single recorded value.
   */
  const chooseStartNew = () => {
    setResumeChoice("new");
    setPendingSaveKey(null);
  };

  /**
   * Take the resumed key as this form's open save.
   *
   * Through the SHADOW setter, like every other write: the URL already holds
   * this value so the mirror is a no-op, and routing it here keeps "nothing
   * reaches the raw setter but the shadow" true.
   */
  const adoptResumedKey = () => {
    if (resumedSaveKey !== null) setPendingSaveKey(resumedSaveKey);
  };

  /**
   * ANSWER THE RESUMED SAVE'S QUESTION BY READING THE CLAIM.
   *
   * Runs once per mount, only when the URL carried a key we minted. The three
   * outcomes are handled where they are decided rather than being collapsed:
   * a read that FAILED is not an empty result, and treating it as one would
   * turn "we could not check" into "nothing was saved".
   */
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
          // A THROW IS THE UNKNOWN CASE, not a refusal. The action returns its
          // own refusals; reaching here means the call itself did not complete.
          ok: false,
          error: INITIAL_SAVE_RESUME_UNKNOWN,
        }),
      );
      if (!live) return;

      if (!res.ok) {
        // ADOPTED EVEN THOUGH THE ANSWER IS UNKNOWN, and this is the safer
        // direction rather than the tidier one. If she decides to save anyway
        // and the first attempt HAD committed, a save carrying the original
        // key is REFUSED by 0223 as a used key with a different payload — she
        // is told. A freshly minted key would silently create the duplicate
        // instead.
        adoptResumedKey();
        setResume({ state: "unknown" });
        setError(INITIAL_SAVE_RESUME_UNKNOWN);
        return;
      }
      if (res.found) {
        // IT COMMITTED — BUT THE CHART MAY NOT SHOW IT YET (Codex, #922
        // 4305501020, P1). If the server page read `blocks` before the
        // original transaction committed and this read ran after, the claim is
        // found while `SessionBlocksView` still holds the pre-commit prop. The
        // message then said the area was "on the chart below" when it was not,
        // and after Close she would reopen Add and create a second one.
        //
        // Fetch the chart and retire this settled URL key in one router
        // navigation. refresh() uses the router's old canonical URL, so a
        // history-only clear can be overwritten by its response. Derive the
        // destination from the address bar and preserve any newer operation.
        const settledHref = settledAreaOperationHref(resumedSaveKey);
        if (settledHref !== null) router.replace(settledHref, { scroll: false });
        parkedLegacyRef.current = null; // the area is saved: nothing parked outlives it
        setResume({ state: "saved", blockId: res.blockId });
        return;
      }
      // NOTHING COMMITTED. Adopt the key so another reload is still
      // reconcilable, and let her save normally — the draft is untouched and
      // unfrozen, which is the whole difference from the first spelling.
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
  /**
   * The retry key of the save in progress, or null when none is open.
   *
   * THIS IS THE WHOLE MECHANISM, and its lifetime is the subtle part - the
   * same rule `save-attempt.ts` states for the edit path. The key identifies a
   * SAVE, not an attempt:
   *
   *   * minted when a save starts and there is none;
   *   * REUSED by every retry of that save, which is what makes the retry
   *     safe - if the first attempt committed and only its answer was lost,
   *     the command returns the original area;
   *   * dropped when she changes the draft, because a changed draft is a
   *     DIFFERENT save - EXCEPT while an attempt is unresolved, where dropping
   *     it would turn the retry into a second area.
   *
   * A key minted per attempt makes idempotence useless while every test still
   * passes, which is precisely why it is held here rather than inside
   * `machineSetupForSave`.
   */
  /**
   * THE KEY SURVIVES A RELOAD, because it is carried in the URL.
   *
   * It used to live only here, so a reload, a tab close or browser Back
   * discarded it — and a save that had COMMITTED and only lost its answer
   * then became a second treatment area when she re-entered the same
   * settings (Codex #860 4302218408). 0223 already dedupes on
   * `(session_id, idempotency_key)` alone, so nothing about the command or
   * the schema changes here; the key simply has to outlive the page.
   *
   * NOT SEEDED FROM THE URL. A resumed key is ADOPTED by the claim read
   * below, once it knows what happened, because a key whose claim may already
   * exist must not be live on a save before anything has checked.
   */
  const [pendingSaveKey, setPendingSaveKeyRaw] = useState<string | null>(null);
  /**
   * THE RETRY KEY OF A SETTINGS-FREE CREATE, held for this form's life and NOT mirrored to the URL (a bare save has no
   * settings to resume). Minted at the first attempt; kept while the answer is unknown so Save again is absorbed by the
   * create claim instead of making a second area; dropped on success and on a definitive refusal (nothing committed).
   */
  const bareCreateKeyRef = useRef<string | null>(null);
  /**
   * THE IDENTITY THE FIRST CREATE ATTEMPT WAS MADE WITH, held with its key until the attempt is resolved.
   * A retry sends this, never the live draft: a lost answer plus a machine panel opened afterwards used to send a different
   * identity under the original key, which 0223 refuses as a payload mismatch. `unresolved` records that an answer was lost,
   * so a later refusal is read as "already saved", not as "nothing committed".
   */
  const createAttemptRef = useRef<{
    identity: { deviceId: string | null; modeKey: string | null; profileId: string | null } | null;
    unresolved: boolean;
  } | null>(null);
  /**
   * MIRRORED AT THE SETTER, not at the call sites.
   *
   * The key is dropped in two places and minted in a third, and the whole
   * mechanism fails silently if any one of them forgets the URL. Shadowing
   * the setter is the same answer this file already uses for `setDraft`, and
   * the same answer `canEditDraft(state, inFlight)` reached by a different
   * route: make the structure carry the rule instead of asking every caller
   * to remember it.
   */
  const setPendingSaveKey = (next: string | null) => {
    setPendingSaveKeyRaw(next);
    syncAreaOperationParam(next);
  };
  const [machineDraft, setMachineDraft] = useState<{
    groups: GroupSubmission[];
    blocking: string | null;
    identity: PendingSetupIdentity;
  } | null>(null);
  // A native draft belongs to convert mode. When the area goes back to the saved-area path (the choice changed, the panel remounted) nothing of it may linger: Save would
  // otherwise mint a create key for a draft the saved-area path never uses.
  useEffect(() => {
    if (block && !convertEligible && machineDraft !== null) {
      setMachineDraft(null);
      identityDraftRef.current = null;
    }
  }, [block, convertEligible, machineDraft]);
  // LEAVING CONVERT MODE returns the area to what it is saved as. The create-mode panel reported "native" while MultiPlex was chosen and the remounted saved-area panel does not report
  // again, so without this the kind stays native and the Mode and legacy fields stay hidden.
  const wasConvertEligible = useRef(false);
  useEffect(() => {
    if (wasConvertEligible.current && !convertEligible && block && !block.machine_profile_id && !block.studio_machine_id) setMachineKind("none");
    wasConvertEligible.current = convertEligible;
  }, [convertEligible, block, setMachineKind]);

  // THE SAVE STATE, derived from what the form already knows rather than kept
  // as a second account of it: Saving while the save runs, Couldn't save after
  // a refusal (the same Save button retries), Unsaved while anything entered
  // has not been saved, and Saved only for an existing area with nothing
  // pending. A new area with nothing entered shows no status, because there is
  // nothing to lose.
  if (initialDraftJson.current === null) {
    initialDraftJson.current = JSON.stringify(draft);
  }
  // Write the baseline into the retained store AFTER the first commit (never during render), before any edit can happen.
  useEffect(() => {
    if (retainKey && retainedBaseline === null && initialDraftJson.current !== null) {
      setRetainedBaseline(initialDraftJson.current);
    }
  }, [retainKey, retainedBaseline, setRetainedBaseline]);
  // THE CREATE ATTEMPT IS AN OWNER. A NEW area saved with prefilled values and an auto-resolved machine has a draft
  // EQUAL to its baseline, and auto-resolution is not an edit, so nothing marked it unsaved: leaving mid-save dropped `bareCreateKeyRef`
  // (not in the URL) and recreating could duplicate a committed save. From submit until a CONFIRMED outcome the attempt is both an unsaved
  // draft and unresolved: in flight (`pending`) or held after a lost answer or a refusal that follows one (`saveUnresolved`). A definitive
  // refusal with no lost answer is a confirmed outcome (nothing committed, key dropped), and a confirmed success closes the form, whose
  // unmount removes this key. Registered like every other owner, so the guard derives from it.
  // `unresolved` IS DELIBERATELY FALSE: `anyUnresolved` is `revisionUnresolved`, which disables Save and Cancel, and in
  // CREATE mode pressing Save again unchanged IS the recovery (INITIAL_SAVE_UNRESOLVED; the retry key makes it safe). `saveUnresolved`
  // already freezes the draft. The guard needs only the draft flag.
  const createAttemptOpen = createLike && (pending || saveUnresolved);
  useReportDraft({ draft: createAttemptOpen, unresolved: false }, draftRegistry.api);
  const dirty =
    JSON.stringify(draft) !== initialDraftJson.current ||
    draftRegistry.view.anyDraft;
  // WHAT THE NEW VIEW'S "This visit" CARD SHOWS ABOUT THIS FORM. Display only: the form reports and never reads it back.
  const [chosenModel, setChosenModel] = useState<string | null>(null);
  useReportVisitDraft(`block:${block?.id ?? "new"}`, {
    machine: visitMachineLine(chosenModel, draft.machineFrequency),
    draftAreas: block ? [] : draft.areas.map(formatAreaLabel),
    unsaved: dirty,
    attention: error !== null,
    activity: `${JSON.stringify(draft)}|${chosenModel ?? ""}`,
  });
  // THE LEAVE PROMPT is the app's own dialog (never a native confirm).
  const [leaveAttempt, setLeaveAttempt] = useState<{ proceed: () => void; dirtyCount: number } | null>(null);
  // ARMED UNTIL A SAVE IS CONFIRMED. It used to be disarmed while "Saving…" was pending, so closing, reloading or
  // following a link mid-save could lose the unconfirmed draft and, for a create, the retry key that keeps a lost answer from becoming a
  // second area. The request is in flight, its outcome is not known, and the draft is not saved: the guard stays armed through the request,
  // through an unknown or lost reply, and through a definitive refusal (the draft is still unsaved). It is bypassed only here, after a
  // CONFIRMED success (`saveConfirmed`, set just before the form closes).
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  useUnsavedGuard(leaveGuardArmed(dirty, saveConfirmed), (proceed, dirtyCount) => setLeaveAttempt({ proceed, dirtyCount }));

  /**
   * The collector's report, plus the key's lifetime rule.
   *
   * A CHANGED DRAFT IS A DIFFERENT SAVE, so the open key is dropped and the
   * next attempt mints a new one. WHILE AN ATTEMPT IS UNRESOLVED it is kept
   * instead: that key is the retry's safety, and dropping it because a
   * remount reported an empty draft would turn the retry into a second area.
   */
  /**
   * A RESUMED SAVE WITH NOTHING TO SEND (Codex, #922 4305550889, P1).
   *
   * The retry key reaches `create_block_with_initial_setup` only inside
   * `initialSetup`, and a freshly reloaded form has an EMPTY machine draft —
   * so pressing Save here sent no key at all, took the ordinary
   * `create_block_with_entry` path, and created the second area this whole
   * mechanism exists to prevent. Keeping the key through draft changes, which
   * is what the previous round fixed, does not help when there is no
   * `initialSetup` for it to travel in.
   *
   * REQUIRING SETTINGS IS NOT A CONVENIENCE, it follows from what the
   * parameter means: `area_op` is only ever minted inside
   * `machineSetupForSave`, so a resumed operation ALWAYS had settings. A bare
   * save in this state is therefore a DIFFERENT save, and it is the one that
   * must not proceed unkeyed while the original may still be committing.
   *
   * AND THAT WAS NOT THE REAL REASON, which I had wrong until a browser test
   * would not write (ops01's ruling on #922 4307515255). Carrying the key on a
   * settings-free save is possible - 0223's settings half is nullable and it
   * still writes the claim - so "unkeyed" was fixable and would not have
   * justified a hold on its own.
   *
   * THE REASON THAT SURVIVES IS THAT A SETTINGS-FREE SAVE CANNOT REPRODUCE
   * THE SETTINGS SHE ENTERED. If the original committed, a keyed bare save is
   * absorbed and she gets the original with its settings - fine. If it never
   * committed, which is what `absent` usually means, it would create an area
   * with NO machine settings and silently discard what she typed before the
   * reload. That is data loss dressed as recovery, and we cannot tell the two
   * cases apart at save time - which is the whole premise of the finding.
   *
   * SO RESUME MEANS RE-ENTER, and the retained key then decides it: identical
   * values are absorbed, different values are refused by name, and a save
   * whose original never committed proceeds once. None of the three loses a
   * setting.
   *
   * THE WAY BACK IS THE CHOICE, NOT A BARE SAVE. 4305701038's trap - a
   * retained key blocking an ordinary settings-free save for ever - is closed
   * by "Start a new area as well", which releases the key. There is no dead
   * end: unsettled with nothing entered offers Start New, or Resume plus her
   * settings.
   *
   * Derived from `machineDraft` directly rather than from
   * `machineSetupForSave()`, because that function MINTS AND STORES a key —
   * calling it during render would set state from a render pass.
   */
  const hasSettingsToSend =
    machineDraft !== null && machineDraft.groups.length > 0;


  const resumedNeedsSettings =
    resumeUnsettled && resumeChoice === "resume" && !hasSettingsToSend;

  /**
   * SHE HAS CONFIRMED THAT THE WHOLE DRAFT IS BACK, not just the settings.
   *
   * THE DEFECT THIS CLOSES (Codex, #922 4307763145). A reload resets the
   * ENTIRE draft - area, minutes, readings, observations, numbing, notes - and
   * the recovery gate treated only `machineDraft.groups` as the lost payload.
   * So Save enabled on one re-entered machine group, and a resume whose
   * original never committed recorded null and default values for everything
   * else: a record quietly thinner than the treatment.
   *
   * A CONFIRMATION RATHER THAN A VALIDATION RULE, deliberately. A blank note
   * or no numbing detail is LEGAL - she may have none - so there is no
   * "required" to lean on, and inventing one would be deciding clinical
   * completeness, which is not this file's to decide. What is wrong is not
   * that fields are empty but that they are empty BY ACCIDENT while she
   * believes she is restoring. This makes the emptiness deliberate.
   *
   * ONLY ON A CHOSEN RESUME. "Start a new area" is authoring a fresh area and
   * already knows it; an ordinary create never had anything to lose.
   */
  const [resumedReconstructed, setResumedReconstructed] = useState(false);
  const resumedUnconfirmed =
    resumeUnsettled && resumeChoice === "resume" && !resumedReconstructed;

  // THE DRAFT REPORT OF A CONVERSION EDITOR (an existing area switched to MultiPlex in place). It only records the draft. An edit form never owns a create operation: an
  // `area_op` in the URL belongs to an unresolved Add-area save, and dropping it here would lose that save's recovery identity (a committed-but-unanswered create could then
  // be saved twice). The create-mode report below also drops the key, so a conversion must not use it.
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
    // NOT WHILE THE RESUMED QUESTION IS OPEN. The collector reports an EMPTY
    // draft on mount, which arrives BEFORE the claim read resolves — so
    // without this the mount report would clear the parameter out of the URL
    // for the width of the round trip, and a reload inside that window would
    // lose the save's identity. The in-flight read owns the key until it has
    // an answer.
    if (!saveUnresolved && !resumeOwnsKey) setPendingSaveKey(null);
  };

  /**
   * The settings to send with the area, or null.
   *
   * THE RETRY KEY IS MINTED HERE, ONCE PER SAVE, through `prepareHandoff` -
   * which also COPIES the groups, so a keystroke landing after the save began
   * cannot change what is recorded while the key still claims it is the same
   * save. A key minted per attempt would make every retry a new save; a key
   * that never changed would make a deliberate second capture impossible.
   */
  const machineSetupForSave = () => {
    const chosen = machineDraft;
    if (!chosen || chosen.groups.length === 0) return null;
    // THE IDENTITY COMES WITH THE DRAFT, from the report that produced it.
    //
    // That is safe only because every change of identity REPORTS - the
    // collector announces its remount with an empty draft, and the panel
    // clears this when no collector renders at all. Without those, a draft
    // typed under one machine could still be live after a switch and would be
    // saved under its own stale identity (Codex, db3373bc P1).
    const identity = chosen.identity;
    // ONE KEY PER SAVE, reused by every attempt at it. `prepareHandoff` still
    // mints through an injected function, so the module stays pure and a test
    // can pin the key; what changed is that the function returns the HELD one.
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
  // PR #191: inline feedback after "Copy settings" so the
  // practitioner knows what was copied and from where.
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  // 0156: stable id so the numbing-notes helper text is programmatically
  // connected to the textarea via aria-describedby.
  const numbingNotesHelpId = useId();
  // Treatment-area picker is collapsed to a compact summary when an area is
  // already selected (e.g. seeded from the plan, or in edit mode); the full
  // region-grouped picker only expands when there's no area yet or the
  // practitioner taps "Change".

  // Probe-lot auto-fill. Runs ONLY when the practitioner CHANGES the probe
  // (never on mount, so an edited block keeps its saved selection), and never
  // over a manual entry.
  //
  // THE DEFECT THIS FIXES. This used to consider ACTIVE INVENTORY ONLY. A studio
  // with no probe inventory therefore got `choose` on every probe pick, the lot
  // field was CLEARED, and the picker rendered "No active inventory lot for this
  // probe. Type the lot/batch manually…", even for a probe whose lot had been
  // charted many times. `resolveProbeLotSuggestion`, which resolves exactly that
  // recorded history, was exported and unit-tested but never called by any
  // application code; this file imported its module for the TYPE only.
  // resolveProbeLotAutofill now owns the whole precedence.
  const [lotStatus, setLotStatus] = useState<LotStatus>(() =>
    (block?.probe_lot_number ?? "").trim() !== "" &&
    (block?.probe_inventory_item_id ?? null) == null
      ? "manual"
      : null,
  );

  // Options (active + expired) for the currently selected probe.
  const probeOptions = useMemo(
    () => probeLotOptionsForProbe(probeLotInventory, draft.probeKey),
    [probeLotInventory, draft.probeKey],
  );

  useEffect(() => {
    // Same probe still selected → leave the field completely alone. This is what
    // lets a typed lot (or a copied one) survive any unrelated re-render: the
    // effect re-runs on every render, and every one of those runs exits here.
    if (draft.probeKey === lotOwnerProbeKey) return;
    // The probe CHANGED. Whatever was in the field belonged to the old probe, so
    // it is dropped unconditionally: manual, copied or auto-filled alike. A lot
    // is probe-specific; carrying one across a probe switch would attach it to a
    // probe it was never used on.
    const result = resolveProbeLotAutofill({
      probeKey: draft.probeKey,
      inventory: probeLotInventory,
      suggestions: probeLotSuggestions,
    });
    setLotOwnerProbeKey(draft.probeKey);
    setLotStatus(result.kind);
    const patch = probeLotDraftPatch(result);
    setDraft((d) => ({ ...d, ...patch }));
    // React to the PROBE changing, not our own writes (setDraft is stable).
  }, [draft.probeKey, lotOwnerProbeKey, probeLotInventory, probeLotSuggestions]);

  // "manual" is a form-local state (a saved manual lot on an edited block); the
  // resolver owns every auto-filled provenance string.
  const lotSourceMessage =
    lotStatus == null || lotStatus === "manual"
      ? null
      : lotStatus === "copied"
        ? // A copied lot is a transcription of another area's record, so say so
          // and say it still needs checking against the package in hand.
          "Copied with these settings: confirm the lot/batch on the package."
        : probeLotSourceMessage(lotStatus);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  // PR #270: single area-change handler shared by the body map and the
  // list-below AreaPicker, so both write the same primary_area and clearing
  // the area also clears side + specifics (no orphan side).

  // "Copy settings from another area in this session" (PR #191 rework after
  // Chloe's smoke). Copies the reusable MACHINE SETUP a practitioner
  // expects: mode, modality, energy, machine frequency and probe.
  // Never the area identity (the practitioner chooses the new area
  // fresh), never MINUTES PERFORMED (an outcome of the treatment that
  // already happened: copying it silently overwrote destination
  // minutes already typed by hand), and never the client response
  // (tolerance / reaction / caution belong to the treatment that
  // already happened, not the one being set up). Area-aware: when a
  // treatment area is already selected and this session has a saved
  // area with the same name, that area's settings win over the most
  // recent one; the inline message says exactly what was copied.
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
    // An older area of the SAME kind of machine is used before refusing (never across kinds).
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
    // Full reusable setup via the shared snapshot contract: block machine
    // settings PLUS the primary (earliest live) entry's mode-gated machine
    // readings (thermolysis/galvanic/units-of-lye/pulse). Destination areas,
    // laterality, custom area detail, destination MINUTES and every outcome/
    // response field are preserved: the patch does not own those keys, and a
    // key it does not own cannot be overwritten by the spread below.
    //
    // The PROBE LOT is the deliberate exception, and an earlier version of this
    // comment wrongly claimed a manually typed destination lot survives. It does
    // NOT: the patch owns probeLotNumber, probeInventoryItemId and
    // probeLotConfirmed, so Copy settings REPLACES a lot already typed here with
    // the source's. That is intended: the lot belongs to the probe being copied
    // and it is made safe by never copying confirmation: the destination lot
    // always lands unconfirmed and the practitioner is asked to check it against
    // the package.
    const firstEntry = firstLiveEntry(source.electrolysis_entries);
    // The lot travels with the probe. Its inventory LINK is carried only when
    // the source's item is still CURRENT STOCK for the copied probe, so a copy
    // can never resurrect a link to an expired, reclassified or (migration
    // 0182) DISCARDED row. "Archived" was always the intent here; the discard
    // lifecycle finally makes it a structural fact rather than a hope.
    const linkable = new Set(
      activeProbeLotOptionsForProbe(
        probeLotInventory,
        source.probe_key ?? "",
      ).map((o) => o.id),
    );
    const patch = buildTreatmentSetupDraftPatch(source, firstEntry, linkable);
    // With a native machine in force only the SHARED fields (probe and lot) are copied; the hidden legacy fields stay
    // cleared, so nothing legacy is ever submitted.
    setDraft((d) => ({ ...d, ...copyPatchForMachine(machineKind, patch) }));
    // Bind the copied lot to the copied probe, so the probe-change effect does
    // NOT then overwrite it with an unrelated historical suggestion. Selecting a
    // different probe afterwards still runs the normal resolver for that probe.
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

  /**
   * EVERY GATE THAT HOLDS THE SAVE, NAMED ONCE.
   * The Save button was disabled by these but `submit()` was not, and other
   * callers reach it directly - the save-status "Try again" button is enabled
   * whenever `error` is set. A FAILED CLAIM LOOKUP sets `error` while
   * `resumeChoicePending` holds Save, so "Try again" ran the create past every
   * recovery gate; with the machine settings not yet rebuilt
   * `machineSetupForSave()` returns null, the create carried NO idempotency key,
   * and a retry after a save that HAD committed made a duplicate treatment area.
   * So the gates live here and `submit()` enforces them for every caller. The
   * Save button keeps its own literal list (source pins read it); a test asserts
   * the two lists name the same flags.
   */
  // The version this editor saves against: fixed at open, moved only by its own identity write (see the hook).
  const [heldVersion, setHeldVersion] = useHeldBlockVersion(block?.updated_at ?? null);
  const blockVersion = block ? heldVersion : null;
  const saveBlocked =
    pending ||
    multiplexLoad === "loading" ||
    resume.state === "checking" ||
    resume.state === "saved" ||
    resumeChoicePending ||
    resumedNeedsSettings ||
    resumedUnconfirmed ||
    // HELD WHILE A MACHINE REVISION IS UNRESOLVED. On an existing block this button saves the AREA and
    // closes the form, which unmounts the entry and discards the
    // retained retry key of a machine save whose answer was lost; if
    // that save had committed, re-entering the settings appends a
    // duplicate immutable capture. It is NOT the recovery for that
    // save - the entry's own "Try saving again" is - so freezing it
    // does not strand her. The create-mode flag is deliberately NOT
    // here: there, pressing Save again unchanged IS the recovery.
    revisionUnresolved ||
    // HELD WHILE A SAVED AREA'S MACHINE CHOICE IS BEING WRITTEN: the block save would
    // commit first, the identity write would then be refused as stale, and the choice would be lost silently.
    identityWritePending;

  // WHAT A HELD SAVE SAYS: the same words on the button's path and on Save visit's.
  const heldMessage = multiplexLoad === "loading" ? MULTIPLEX_LOADING_MESSAGE : "This area is not ready to save.";

  // THE ONE SAVE. The Save button and Save visit both run it, so there is ONE path (same gates, same retry key). It returns what happened on
  // EVERY exit: a validation refusal, a hold, a refusal, a lost answer or a save, never a promise that stays pending.
  function runSave(): Promise<SaveOutcome> {
    // A form open on MultiPlex only from the saved label, with no MultiPlex reading entered, is an ORDINARY edit: the parked legacy values go back into the save, so the label and values are kept.
    const labelOnlyIdle = labelOnlyOpen && !(machineDraft && machineDraft.groups.length > 0);
    return runSaveFor(labelOnlyIdle && parkedLegacyRef.current ? { ...draft, ...parkedLegacyRef.current } : draft, labelOnlyIdle);
  }
  function runSaveFor(draft: Draft, labelOnlyIdle: boolean): Promise<SaveOutcome> {
    if (saveBlocked) return Promise.resolve({ status: "held", message: heldMessage });
    const fail = (message: string): Promise<SaveOutcome> => {
      setError(message);
      return Promise.resolve({ status: "failed", message });
    };
    setError(null);
    // A MULTIPLEX CHOICE THAT COULD NOT LOAD: saving now would write the previous machine's (legacy) area. Refuse, keep the draft.
    if (multiplexLoad === "failed" && !labelOnlyIdle) return fail(MULTIPLEX_LOAD_FAILED_MESSAGE);
    // THE MACHINE DRAFT BLOCKS THE SAVE WHEN IT IS HALF-FINISHED, and says
    // which group and why. Skipping it would discard numbers she typed;
    // sending it would be refused by the command after a round trip.
    if (machineDraft?.blocking) {
      return fail(machineDraft.blocking);
    }
    // AN UNRESOLVED INITIAL SAVE IS RETRYABLE, and this is where it used to be
    // refused: the form returned early and told her to reload the chart,
    // because a second attempt created a second treatment area. 0223's create
    // claim closed that, so the retry now proceeds and carries the same key.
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
    // PR 2: explicit custom-area intent. A non-empty area that isn't canonical
    // can only come from the picker's "Other" free-text path, so flag it so the
    // server accepts it as a deliberate custom area (not a typo/garbage).
    const areaIsCustom =
      trimmedArea.length > 0 && !isCanonicalTreatmentArea(trimmedArea);
    const trimmedDetail = draft.customAreaDetail.trim();
    if (trimmedDetail.length > CUSTOM_AREA_DETAIL_MAX) {
      return fail(`Specifics must be ${CUSTOM_AREA_DETAIL_MAX} characters or fewer.`);
    }

    // Readings (the first pass). All optional except pulse, which defaults
    // to 1. Light client-side range checks; the action re-validates and
    // also nulls fields that don't apply to the chosen mode.
    const tInt = parseOptionalNumber(draft.thermolysisIntensityPercent, {
      int: true,
      min: 0,
      max: 100,
      label: "Thermolysis intensity",
    });
    if (!tInt.ok) return fail(tInt.error);
    // PR #165. Drop int: true so the parser preserves fractional
    // seconds like 0.15 / 0.2. Migration 0071 widened the DB
    // column to numeric so the round trip is now lossless.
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
    // galvanic_intensity_percent is retired: not parsed, not validated, not sent.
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
    // Pulse delay is only recorded when multiple pulses were done. When
    // applicable, validate the range here so the practitioner gets the exact
    // message; the server re-validates (defense-in-depth).
    let pulseDelaySeconds: number | null = null;
    if (pulseCount != null && pulseCount > 1 && draft.pulseDelay.trim() !== "") {
      const pd = Number(draft.pulseDelay);
      if (!Number.isFinite(pd) || pd < PULSE_DELAY_MIN || pd > PULSE_DELAY_MAX) {
        return fail("Pulse delay must be between 0.03 and 1.90 seconds.");
      }
      pulseDelaySeconds = Math.round(pd * 100) / 100;
    }

    // PR #190: structured client response, shared by create + edit.
    const clinicalResponse = {
      toleranceRating: draft.toleranceRating
        ? parseInt(draft.toleranceRating, 10)
        : null,
      // Charting unification: the reaction is captured in the merged
      // observation_chips selection. PRESERVE a historical reaction_type while
      // its equivalent chip is still selected (so an unrelated edit never erases
      // it); clear it ONLY when the practitioner explicitly deselects that
      // reaction. Never invent/collapse a reaction_type from chips: a new
      // record keeps reaction_type NULL and lives entirely in observation_chips.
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
      // PR #279: numbing record ("" -> Not recorded -> null in the action).
      numbingStatus: draft.numbingStatus || null,
      // 0156: optional numbing note. Always sent; the server keeps it only when
      // the saved status is "used" (else stores NULL). Held in draft across
      // status toggles so a mistaken toggle doesn't lose typed text.
      numbingNotes: draft.numbingNotes,
    };

    const readings = {
      thermolysisIntensityPercent: tInt.value,
      thermolysisDurationSeconds: tDur.value,
      galvanicMa: gMa.value,
      galvanicDurationSeconds: gDur.value,
      unitsOfLye: ul.value,
      pulseCount,
      pulseDelaySeconds,
      hairsTreated: hairs.value,
      comments: draft.comments,
      observationChips: draft.observationChips,
    };

    // COMPUTED ONCE PER ATTEMPT. Calling `machineSetupForSave()` again in
    // the catch would mint a SECOND retry key for the same save, which is the
    // defect the key exists to prevent.
    // A CONVERSION mints NO key here: machineSetupForSave() stores one and writes it to the URL (area_op), which a conversion never uses (the server derives its own), and
    // closeForm leaves it in an edit form, so the next Add area would offer recovery for a save that never existed.
    const convertSave = Boolean(block && convertEligible && multiplexSelected && multiplexRoute && !labelOnlyIdle);
    const attachedSetup = convertSave ? null : machineSetupForSave();
    return (async (): Promise<SaveOutcome> => {
      // HON-8: SAVE IS THE SWITCH. A saved legacy area with MultiPlex chosen is converted by the one convert action: it creates the MultiPlex area (readings, shared
      // fields from THIS form), then retires the earlier area. The create key is derived server-side from the earlier area, so a double or retried Save is answered
      // with the area already made and only finishes the retire.
      if (convertSave && block && multiplexRoute) {
        // The readings are COPIED (a keystroke after the press cannot change what the retry sends). NO key is minted here: the server derives the one key from the
        // earlier area and replaces this placeholder, so every attempt at this switch presents the same key by construction.
        const chosen = machineDraft;
        const handoffGroups = chosen ? chosen.groups.filter((g) => g.readings.length > 0).map((g) => ({ ...g })) : [];
        const res = await convertAreaToMultiplexAction({
          clientId,
          sessionId,
          blockId: block.id,
          multiplexDeviceId: multiplexRoute.deviceId,
          generation: convertGeneration,
          replacementToken,
          // The version this form loaded: a stale switch is refused like a stale edit (another tab saved the area since).
          expectedUpdatedAt: blockVersion,
          // The live passes this form was opened with: adding a pass does not move the area's version, so the switch is refused if another tab added one since.
          legacyPassIds: livePassIds ?? [],
          shared: {
            minutesPerformed: minutesNum,
            probeOptionKey: draft.probeKey || null,
            probeLotNumber: draft.probeLotNumber.trim() || null,
            probeLotConfirmed: draft.probeLotConfirmed,
            probeInventoryItemId: draft.probeInventoryItemId,
            areas: draft.areas,
            readings: { hairsTreated: hairs.value, comments: draft.comments, observationChips: draft.observationChips },
            ...clinicalResponse,
          },
          initialSetup: chosen && handoffGroups.length > 0 ? { machineId: chosen.identity.deviceId as string, modeKey: chosen.identity.modeKey as string, idempotencyKey: CONVERT_KEY_PLACEHOLDER, groups: handoffGroups } : null,
        }).catch(() => ({ ok: false as const, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true as const, unresolved: true as const, nextGeneration: undefined, replacementToken: undefined }));
        if (!res.ok) {
          setError(res.error);
          if (res.nextGeneration !== undefined) setConvertGeneration(res.nextGeneration);
          if (res.replacementToken) setReplacementToken(res.replacementToken);
          // A REPLACEMENT MAY NOW EXIST (a partial or unresolved answer): this form is committed to the conversion. A label-only form must not fall back to the ordinary edit
          // of the earlier area when every reading is then cleared: that would edit and close the earlier area while the replacement kept its readings (Codex P2 4800139112).
          // The conversion judges the retry against the replacement instead (a reading removal is refused there, and the form stays editable).
          if (res.partial || res.unresolved) setLabelOnlyOpen(false);
          // ONLY an unresolved answer (it may have committed) holds the draft: pressing Save again, unchanged, replays it. Any plain failure, an unfinished retire included, leaves the
          // form EDITABLE (and clears an earlier hold), so an edit made now reaches the server with the replacement's version.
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
        if (res.notice) {
          // A line to read before moving on: keep the form (frozen) until OK.
          setConvertNotice(res.notice);
          setSaveUnresolved(true);
          return { status: "saved" };
        }
        closeForm();
        router.refresh();
        return { status: "saved" };
      }
      if (block) {
        // Edit: update the treatment area + its first entry's readings.
        // block_name/block_notes are preserved (the combined action never
        // writes them); entries 2..N are untouched.
        const res = await updateTreatmentAreaWithEntryAction({
          clientId,
          sessionId,
          blockId: block.id,
          firstEntryId: firstEntry?.id ?? null,
          // Optimistic concurrency: the version this form loaded (0129).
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
          // Multi-area (0128): authoritative when non-empty; the action derives
          // the legacy primary_area/side projection from it.
          areas: draft.areas,
          readings,
          ...clinicalResponse,
        }).catch(() => ({
          // A LOST ANSWER IS NOT A REFUSAL and must not throw out of the transition (that tears the form down with the draft in it). The
          // draft stays, the leave guard stays armed, and she is told the result is unknown.
          ok: false as const,
          error: EDIT_SAVE_UNCONFIRMED,
        }));
        if (!res.ok) {
          setError(res.error);
          // A LOST ANSWER (the transport failed) is unknown, not "did not save": the edit may have committed.
          return res.error === EDIT_SAVE_UNCONFIRMED ? { status: "unknown" } : { status: "failed", message: res.error };
        }
        setSaveConfirmed(true);
        closeForm();
        return { status: "saved" };
      }
      // Create: one save → treatment area + first entry. block_name omitted
      // (null), the section title falls back to the area, then a muted
      // placeholder.
      const nativeCreate = machineKind === "native";
      const bareKey = attachedSetup ? null : (bareCreateKeyRef.current ??= crypto.randomUUID());
      createAttemptRef.current ??= { identity: identityDraftRef.current, unresolved: false };
      const attemptIdentity = createAttemptRef.current.identity;
      const res = await createTreatmentAreaWithEntryAction({
        clientId,
        sessionId,
        createKey: bareKey,
        // A NEW AREA ON A NATIVE MACHINE (MultiPlex) carries NO legacy mode or legacy readings: whatever she typed under Thermolysis, Blend or
        // Galvanic before switching is parked in memory (and comes back if she switches back), never saved under the native machine. The shared
        // entries (areas, minutes, probe, lot, hairs, notes, observations, tolerance, numbing) are not mode readings and are always sent.
        mode: nativeCreate ? null : ((draft.mode || null) as ElectrolysisMode | null),
        apilusModality: nativeCreate ? null : ((draft.apilusModality || null) as ApilusModality | null),
        energyLevel: nativeCreate ? null : elNum,
        minutesPerformed: minutesNum,
        probeOptionKey: draft.probeKey || null,
        probeLotNumber: draft.probeLotNumber.trim() || null,
        probeLotConfirmed: draft.probeLotConfirmed,
          probeInventoryItemId: draft.probeInventoryItemId,
        // Frequency is a legacy-only field too (parked with the others): a native create never sends it.
        machineFrequency: nativeCreate ? null : ((draft.machineFrequency || null) as MachineFrequency | null),
        primaryArea: trimmedArea || null,
        side: draft.side || null,
        customAreaDetail: trimmedDetail || null,
        areaIsCustom,
        // Multi-area (0128): authoritative when non-empty.
        areas: draft.areas,
        readings: nativeCreate
          ? { ...readings, thermolysisIntensityPercent: null, thermolysisDurationSeconds: null, galvanicMa: null, galvanicDurationSeconds: null, unitsOfLye: null, pulseCount: null, pulseDelaySeconds: null }
          : readings,
        ...clinicalResponse,
        // THE SETTINGS, WHEN THERE ARE ANY. `prepareHandoff` mints the retry
        // key ONCE and copies the groups, so a keystroke after the save began
        // cannot change what is recorded while the key still claims it is the
        // same save. Null when nothing was entered, which is an ordinary save
        // of an area with no machine settings.
        initialSetup: attachedSetup,
        // THE CHOSEN MACHINE, saved with the area in the same transaction. Null
        // when none was chosen, which saves exactly as before.
        machineIdentity: attemptIdentity
          ? {
              machineId: attemptIdentity.deviceId,
              modeKey: attemptIdentity.modeKey,
              profileId: attemptIdentity.profileId,
            }
          : null,
      }).catch(() => {
        // THE TRANSPORT FAILED, so the server's answer is UNKNOWN - not
        // negative. The area may well have been created.
        //
        // AND HERE THE ADVICE IS THE OPPOSITE OF THE EDIT PATH'S. A save
        // against an existing block is safely retryable, because the
        // submission command recognises its retry key. This one creates the
        // block FIRST, so the key is scoped to a block that did not exist on
        // the first attempt: pressing Save again produces a SECOND treatment
        // area with a second copy of the settings. Proved against a real
        // database in tests/db/machine-initial-save.db.test.ts.
        //
        // So she is told to LOOK, and the control is held closed, rather than
        // being offered a retry that duplicates her treatment.
        return {
          ok: false as const,
          // EVERY create is keyed now, so a lost answer is retryable for a bare save too.
          error: INITIAL_SAVE_UNRESOLVED,
          unresolved: true,
        };
      });
      if (!res.ok) {
        if ("unresolved" in res && res.unresolved) {
          createAttemptRef.current.unresolved = true;
          setError(res.error);
          setSaveUnresolved(true);
          return { status: "unknown" };
        } else if (createAttemptRef.current.unresolved) {
          // A REFUSAL AFTER A LOST ANSWER IS NOT "NOTHING COMMITTED". The first attempt may have saved; the key stays so the
          // next retry cannot mint a second area, and the practitioner is told to reload and look.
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
      // THE SAVE IS CLOSED. The next one is a different save and mints its own
      // key; keeping this one would make a deliberate second area look like a
      // retry of the first and be answered with it.
      setPendingSaveKey(null);
      setSaveUnresolved(false);
      setSaveConfirmed(true);
      closeForm();
      return { status: "saved" };
    })();
  }

  // The button: the same save, inside a transition so `pending` engages (it is part of `saveBlocked`).
  function submit() {
    startTransition(async () => {
      await runSave();
    });
  }

  // SAVE VISIT runs the same save through the same transition. `runSave` itself refuses (held) under every gate in `saveBlocked`, and a
  // retry after a lost create answer carries the same key, exactly as the button does. Nothing unsaved and no error: no call is made.
  const saveRootRef = useRef<HTMLDivElement>(null);
  useRegisterVisitSaver(`block:${block?.id ?? "new"}`, block ? "Treatment area" : "New treatment area", saveRootRef, () => {
    if (saveBlocked) {
      // shown on this section (derived from the load state), where the result line sends the practitioner
      if (multiplexLoad === "loading") setVisitNoticeSeq(multiplexState.seq);
      return Promise.resolve<SaveOutcome>({ status: "held", message: heldMessage });
    }
    // A FAILED MultiPlex load has nothing dirty to save, so the generic "nothing to save" answer below would let Save visit pass silently: refuse it.
    if (multiplexLoad === "failed" && !(labelOnlyOpen && !(machineDraft && machineDraft.groups.length > 0))) {
      setVisitNoticeSeq(multiplexState.seq);
      return Promise.resolve<SaveOutcome>({ status: "held", message: MULTIPLEX_LOAD_FAILED_MESSAGE });
    }
    // AN EXISTING AREA WITH UNSAVED MACHINE SETTINGS IS HELD: saving the area closes its form, which would unmount the readings entry and
    // lose what was typed there, and Save visit never drives that entry's own save. The practitioner saves or discards it with its own button first.
    if (block && !convertEligible && draftRegistry.view.anyDraft) {
      const message = "This area has unsaved machine settings. Save or discard them first, then Save visit.";
      setError(message); // shown on this section, where the result line sends the practitioner
      return Promise.resolve<SaveOutcome>({ status: "held", message });
    }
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
  // Shared UI mode-gating (same helper the whole-session copy editor uses).
  const modeSections = resolveModeSections(mode);
  const showModality = modeSections.showModality;
  // Chloe (6 Dec 2026): narrowed to what the chosen machine offers; the stored value is always kept (old readings show and save unchanged).
  // A saved area narrows by its OWN stored machine model until (or unless) the machine panel reports the chosen one; the panel loads
  // asynchronously, and an old xCell area must not offer MicroFlash or Flash in the meantime (Chloe, #2016).
  const modelForModes = chosenModel ?? block?.machine_profile_id ?? null;
  const modalityOptions = selectableApilusModalities(mode, modelForModes, block?.apilus_modality, draft.apilusModality);

  // PR #279 (Chloe charting feedback): OmniBlend-specific reading layout. For
  // OmniBlend the galvanic settings are charted BEFORE thermolysis, OmniBlend
  // thermolysis has no duration, and galvanic has no intensity. Other modalities
  // are intentionally NOT changed (pending Chloe's review of the rest). Hiding an
  // input never clears a stored value: an existing reading round-trips on save,
  // so historical OmniBlend records are not rewritten; new ones leave it empty.
  const isOmniblend = draft.apilusModality === "Omniblend";

  const thermoSection =
    showLegacyFields && modeSections.showThermo ? (
      <div className="flex flex-col gap-3">
        {mode === "blend" && (
          <SectionLabel>
            Thermolysis
          </SectionLabel>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {!isOmniblend && (
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">
                Thermolysis duration (s)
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
            <span className="text-sm font-medium">Thermolysis intensity %</span>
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
        {/* Pulse count is a THERMOLYSIS concept (Chloe): it lives inside the
            thermolysis section and is labeled "Thermolysis pulse count". Shown
            for thermolysis + blend (this section); pure galvanic has none. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Thermolysis pulse count</span>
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
            <span className="self-center text-xs text-neutral-500">
              Pulses per hair (1 to {PULSE_COUNT_MAX}).
            </span>
          </div>
          {Number(draft.pulseCount) > 1 && (
            <div className="mt-2 flex flex-col gap-1.5">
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
              <span className="text-xs text-neutral-500">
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
      <div className="flex flex-col gap-3">
        {mode === "blend" && (
          <SectionLabel>
            Galvanic
          </SectionLabel>
        )}
        {/* MACHINE ORDER (Chloe): units of lye, then galvanic duration, then mA
            the order the Apilus shows them, so she can read straight down.
            The canonical list lives in lib/sessions/reading-field-order.ts. */}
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
            <span className="text-sm font-medium">Galvanic duration (s)</span>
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
          {/* Galvanic intensity % is a RETIRED input (Chloe / PicoBlend feedback).
              It is no longer captured, hydrated, or sent by this form. Historical
              values are preserved SERVER-SIDE: the update path omits the column, so
              editing a legacy galvanic entry never touches its recorded intensity;
              new entries always store NULL. No migration, no backfill. */}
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
      {/* MPX-03. Machine first: the exact model is chosen before the settings
          it governs, and the panel then shows that model's own fields under the
          machine's labels and units. It is a DISPLAY surface - it records
          nothing, and says so - so every field below remains the record and is
          untouched by it. No studio or practitioner id reaches this form, so
          identity is derived on the SERVER by machine-setup-actions.ts, which
          takes no studio or practitioner argument at all - so the client cannot
          name an owner, and cannot name the wrong one. See
          components/machines/machine-first-setup-connected.tsx.

          The block id is passed only when one EXISTS: a new settings block has
          no row yet, so there is nothing to record readings against and the
          panel shows the field contract read-only instead of inviting a value
          it would have to discard. */}
      <DraftRegistryProvider api={draftRegistry.api} view={draftRegistry.view}>
      <MachineFirstSetupConnected
        // The panel's mode (saved area with the block id, or create mode) follows the choice, so a change of mode is a fresh mount: it loads in the right mode and takes the pending
        // MultiPlex request on mount. Values typed in the form itself (legacy readings, notes) live here and survive it.
        key={convertEligible ? "convert" : "saved"}
        blockId={block?.id ?? null}
        clientId={clientId}
        sessionId={sessionId}
        // CREATE MODE ONLY. With no block there is nothing to record against,
        // so the panel hands its draft here and THIS form's Save carries it:
        // `create_block_with_initial_setup` writes the area and the settings
        // in one transaction. On an EXISTING block the panel records directly
        // and this is not supplied, so the two paths never both run.
        onSettingDraft={block ? (convertEligible ? onConversionDraftChanged : undefined) : onSettingDraftChanged}
        // THE MACHINE SETTINGS ARE PART OF THE SAME PAYLOAD. In create mode
        // the panel's draft is carried into THIS form's save, so the digest
        // covers it too and it has to freeze with everything else - the same
        // flag, not a second rule that could disagree.
        settingDraftFrozen={draftFrozen}
        // THE PANEL'S REVISION SAVE REACHES THIS FORM through the registry above, so the Cancel button
        // below can be frozen by it (Codex, #860 4302176844).
        onIdentityWritePending={setIdentityWritePending}
        // A studio-default frequency is prefilled, not typed: it does not count as entered work.
        // A persisted frequency counts even when it equals the default (autoSelectHeld).
        holdAutoSelect={convertEligible || convertEntered || identityless || autoSelectHeld(draft, defaultMachineFrequency, block?.machine_frequency)}
        convertFromLegacy={convertEligible}
        parkStore={convertParkStore}
        // THE SAVED CHOICE of this area (the record), not a preference.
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
        multiplexReadingsHost={multiplexReadingsHost}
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
      </DraftRegistryProvider>

      {copyMessage && (
        <p className="text-xs text-neutral-600 dark:text-neutral-400" role="status">
          {copyMessage}
        </p>
      )}
    </Fragment>
  );
  const areasSection = (
    <Fragment key="areas">
      {/* Multi-area (0128): areas treated with these settings, each with its
          own laterality. Replaces the single-area picker; the server persists
          canonical session_block_areas rows + a legacy primary_area/side. */}
      <MultiAreaEditor
        value={draft.areas}
        onChange={(areas) => update("areas", areas)}
        idPrefix={`area-${block?.id ?? "new"}-${sessionId}`}
      />
    </Fragment>
  );

  return (
    <div className="flex flex-col gap-5 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
      <ConfirmDialog
        open={leaveAttempt !== null}
        title={leaveDialogCopy(leaveAttempt?.dirtyCount ?? 1).title}
        description={leaveDialogCopy(leaveAttempt?.dirtyCount ?? 1).description}
        confirmLabel="Leave"
        cancelLabel="Stay"
        onConfirm={() => {
          const go = leaveAttempt?.proceed;
          setLeaveAttempt(null);
          go?.();
        }}
        onCancel={() => setLeaveAttempt(null)}
      />
      {(() => {
        const state: SaveState | null = pending
          ? { status: "saving" }
          : error
            ? { status: "failed", message: error }
            : dirty
              ? { status: "unsaved" }
              : isEdit
                ? { status: "saved" }
                : null;
        return state ? (
          <SaveStatus
            state={state}
            onRetry={saveBlocked ? undefined : () => submit()}
          />
        ) : null;
      })()}
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-medium">
          {isEdit ? "Edit settings block" : "Add settings block"}
        </h3>
        {!isEdit && previousBlock && (
          <button
            type="button"
            onClick={copySettings}
            // Copying another area's settings REPLACES most of the payload,
            // so it is the largest possible edit under a held retry key.
            disabled={pending || draftFrozen}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Copy settings from another area in this session
          </button>
        )}
      </div>

      {/* ORDER. Current view: machine panel, then the areas (as it always was). New view: Areas treated first, then the
          machine panel under "Treatment settings", with numbered step headings. Both are KEYED siblings of one list, so
          switching moves them without remounting: the machine panel's typed settings and the area picks stay as they
          are. */}
      {isNewView
        ? [
            <NewViewStep key="step-areas" n={1} title="Choose areas" />,
            <NewViewHint key="hint-areas" testId="new-view-hint-areas">
              One settings block can cover several areas.
            </NewViewHint>,
            areasSection,
            <NewViewStep key="step-settings" n={2} title="Enter settings" />,
            // Shown only when a machine really is selected (a saved native unit, or the unit the panel reports).
            machineKind !== "none" ? (
              <NewViewHint key="hint-machine" testId="new-view-hint-machine">
                Your machine is already selected.
              </NewViewHint>
            ) : null,
            machineSection,
          ]
        : [machineSection, areasSection]}

      {/* Machine settings come after the area, in Chloe's charting
          order: frequency, mode, modality, then probe and lot.
          Minutes performed moved to the end, after the readings. */}
      {showLegacyFields && (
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
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">Mode</span>
        <div className="flex flex-wrap gap-2">
          {ELECTROLYSIS_MODES.map((m) => {
            // Pressing Blend or Galvanic while MultiPlex is chosen SELECTS it (the parked Thermolysis readings go back first), never toggles it off.
            // MULTIPLEX LIVES UNDER THERMOLYSIS (practitioner feedback): while it is chosen the Thermolysis pill stays pressed, and the Modality choice below
            // names MultiPlex. Blend and Galvanic never show as pressed under it.
            const selected = multiplexSelected ? m.value === "thermo" : draft.mode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                aria-pressed={selected}
                disabled={multiplexSaved || draftFrozen || identityWritePending}
                onClick={() => {
                  // Thermolysis is already the mode while MultiPlex is chosen: pressing it again changes nothing. The way out is another modality
                  // (below) or Blend/Galvanic.
                  if (!(multiplexSelected && m.value === "thermo")) {
                    // LEAVING MULTIPLEX BY CHOOSING A LEGACY MODE: the readings parked when they picked MultiPlex go back FIRST, under the mode they were typed
                    // in; then the mode they clicked is selected. Restoring them AFTER the click (the leave-MultiPlex request does) would put the parked mode
                    // back over their choice and save the wrong mode.
                    let base: Draft = draft;
                    if (multiplexSelected && parkedLegacyRef.current) {
                      base = { ...draft, ...parkedLegacyRef.current };
                      parkedLegacyRef.current = null;
                    }
                    if (base !== draft) setDraft({ ...base, mode: selected ? "" : m.value });
                    else update("mode", selected ? "" : m.value);
                    // Leaving MultiPlex returns the area to the existing xCell workflow.
                    // ALWAYS a new token, even before MultiPlex is selected: a MultiPlex click whose load is pending is replaced here, so its late answer
                    // matches nothing and can neither select MultiPlex over this mode nor refuse the Save.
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

      {((showLegacyFields && showModality) || multiplexSelected) && (
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Modality</span>
          <select
            data-testid="modality-select"
            value={multiplexSelected ? MULTIPLEX_MODALITY : draft.apilusModality}
            disabled={multiplexSaved || draftFrozen || identityWritePending}
            onChange={(e) => {
              const next = e.target.value;
              setLabelOnlyOpen(false);
              // MULTIPLEX UNDER THERMOLYSIS: where the route is offered (a NEW area), choosing MultiPlex starts the native xCell Pur load. The stored
              // modality label is NOT set; the native area carries no legacy modality. Where it is not offered (an existing legacy entry, no route)
              // it stays the plain label it has always been. Offer is decided by route and identity, never by the label's text.
              if (next === MULTIPLEX_MODALITY && (multiplexOffered || (identityless && multiplexRoute !== null)) && !multiplexSelected) {
                dispatchMultiplex({ t: "select" });
              } else if (multiplexSelected) {
                // LEAVING MULTIPLEX BY CHOOSING ANOTHER MODALITY: the parked readings come back first under the mode they were typed in (Thermolysis),
                // then the modality they picked is applied over them. Choosing MultiPlex again changes nothing.
                if (next !== MULTIPLEX_MODALITY) {
                  const back = parkedLegacyRef.current;
                  parkedLegacyRef.current = null;
                  setDraft({ ...draft, ...(back ?? {}), mode: "thermo", apilusModality: next });
                  dispatchMultiplex({ t: "legacy" });
                }
              } else {
                // ANY OTHER MODALITY while MultiPlex is not selected or saved REPLACES the request, as a mode pill does: a new token, so a pending
                // load's late answer matches nothing and a failed load's refusal is cleared.
                dispatchMultiplex({ t: "legacy" });
                setDraft((d) => ({
                  ...d,
                  apilusModality: next,
                  // PR #279: OmniBlend has no thermolysis duration. Clear any value
                  // typed under a different modality so a NEW OmniBlend record can't
                  // persist a now-hidden reading. (Editing an existing OmniBlend
                  // record seeds from the saved entry and fires no onChange, so its
                  // history is preserved.) Galvanic intensity is retired everywhere,
                  // so there is nothing to clear for it here.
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
      {convertEligible && multiplexSelected && (
        <InPlaceSummary notice={convertNotice} onContinue={() => { setConvertNotice(null); closeForm(); router.refresh(); }} />
      )}

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">Probe</span>
        <span className="text-xs text-neutral-500">
          Optional. Used for accurate electrolysis charting.
        </span>
        {!isEdit && priorProbe && !draft.probeKey && !draft.probeLotNumber && (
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
          onChange={(key) => update("probeKey", key)}
        />
        {/* PR #205 (migration 0085): lot/batch number off the probe
            box, required by the health-inspection client procedure
            record. Optional; saved on this treatment area.
            PR #279 (migration 0095): can be auto-suggested from the
            sterile-item records and CONFIRMED for this treatment. A
            suggestion is never saved as confirmed until the practitioner
            taps Confirm; typing always works and un-confirms. */}
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">Probe lot/batch number</span>
          {/* Migration 0128 charting release: searchable ACTIVE probe-lot
              selector backed by the studio's sterile-item inventory. Manual
              entry always works (typing sets the value and is never replaced);
              selecting a lot fills the field. The SAVED value is still the
              free-text lot-number snapshot on session_blocks.probe_lot_number,
              no FK, so archiving/expiring a lot never rewrites past charting. */}
          <ProbeLotSelect
            value={draft.probeLotNumber}
            selectedInventoryItemId={draft.probeInventoryItemId}
            options={probeOptions}
            inventoryHref="/records?section=sterile"
            onSelectInventory={(option) => {
              // An explicit inventory selection: store the durable id + the
              // option's visible lot number, reset confirmation, NOT manual.
              setDraft((d) => ({
                ...d,
                probeInventoryItemId: option.id,
                probeLotNumber: option.lotNumber,
                probeLotConfirmed: false,
              }));
              // An explicit pick also binds the value to the current probe.
              setLotOwnerProbeKey(draft.probeKey);
              setLotStatus(null);
            }}
            onManualChange={(value) => {
              // Typing clears any inventory link and un-confirms. The value is
              // bound to the CURRENTLY selected probe: it survives every
              // unrelated re-render while that probe stays selected, and is
              // dropped the moment a different probe is chosen. Clearing it back
              // to empty drops the provenance line but keeps the binding, so the
              // field stays empty until she picks a different probe.
              setDraft((d) => ({
                ...d,
                probeInventoryItemId: null,
                probeLotNumber: value,
                probeLotConfirmed: false,
              }));
              // The typed value belongs to the probe selected RIGHT NOW.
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
          <span className="text-xs text-neutral-500">
            Used for health inspection and client procedure records.
          </span>
        </div>

        {/* Migration 0155: the inventory-backed lot source/status message
            (last-confirmed auto-fill / only-active / choose) is rendered
            immediately under the selector above; manual/linked state shows as a
            badge in the selector. */}

        {/* PR #279: confirm control + state. Only meaningful once a lot is
            present; confirmation is explicit (never automatic). */}
        {draft.probeLotNumber.trim() !== "" && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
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

      {/* Treatment readings: the first pass, captured on this same page so
          there is no second form after saving. Mode-aware: thermolysis
          fields for thermolysis/blend, galvanic fields for galvanic/blend.
          All optional (pulse defaults to 1). Saved as the treatment area's
          first entry, keyed to the chosen area. */}
      <section aria-label="Treatment readings" className="flex flex-col gap-4 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        <span className="text-sm font-medium">Treatment readings</span>
        <div ref={setMultiplexReadingsHost} className="flex flex-col gap-3 empty:hidden" />

        {/* PR #279 (Chloe): energy level lives UNDER Treatment readings now (it
            used to sit near modality). Same energy_level column; UI move only. */}
        {showLegacyFields && (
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
        )}

        {/* MACHINE ORDER (Chloe): the COMPLETE galvanic group precedes
            thermolysis for every blend modality: PicoBlend, OmniBlend,
            MultiBlend, EvoluBlend, SynchroBlend, not only OmniBlend as before.
            Pure modes render whichever single group applies. */}
        {galvSection}
        {thermoSection}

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
      </section>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Minutes performed (optional)</span>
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
        <span className="text-xs text-neutral-500">
          Used for total treatment time if you track it.
        </span>
      </label>

      {isNewView ? <NewViewStep n={3} title="Record response" optional /> : null}

      {/* PR #279 (migration 0095): numbing record: a factual note of whether
          the client used numbing before treatment. "Not recorded" (NULL) is the
          default. No advice / dosing / product guidance. */}
      <div className="flex flex-col gap-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        <span className="text-sm font-medium">Numbing</span>
        <div className="flex flex-wrap gap-2">
          {NUMBING_OPTIONS.map((opt) => {
            const selected = draft.numbingStatus === opt.value;
            return (
              <button
                key={opt.value || "not-recorded"}
                type="button"
                aria-pressed={selected}
                onClick={() => update("numbingStatus", opt.value)}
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
        {/* 0156: ONE optional free-text note, revealed ONLY when numbing was
            used. Factual, no dosing/timing/medical instructions. The draft
            value is retained across status toggles (so toggling back to "used"
            restores it); the server discards it unless the saved status is
            "used". Label wraps the textarea (accessible name) and the helper is
            connected via aria-describedby; full-width so it never overflows at
            390px; vertically resizable. */}
        {draft.numbingStatus === "used" && (
          <label className="flex flex-col gap-1">
            <SectionLabel>
              Numbing notes (optional)
            </SectionLabel>
            <textarea
              rows={3}
              value={draft.numbingNotes}
              onChange={(e) => update("numbingNotes", e.target.value)}
              data-testid="numbing-notes"
              aria-describedby={numbingNotesHelpId}
              placeholder="Record the product or any relevant details"
              className="w-full min-h-[5rem] resize-y rounded-md border border-neutral-300 bg-white px-3 py-3 text-base leading-relaxed outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
            />
            <span id={numbingNotesHelpId} className="text-xs text-neutral-500">
              Record the product or any relevant details.
            </span>
          </label>
        )}
      </div>

      {/* Client tolerance (PR #279): label-based comfort scale. The CONTROL is
          labels (the raw 1-5 was not intuitive), but the stored value is still
          the 1-5 smallint tolerance_rating, so every existing record maps
          cleanly. Factual comfort descriptions, no medical judgment. */}
      <div className="flex flex-col gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        <div>
          <span className="text-sm font-medium">Client tolerance</span>
          <p className="text-xs text-neutral-500">
            Optional. How did the client tolerate this area?
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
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

      {/* UNIFIED (Chloe): "Treatment observations & skin response" is ONE box,
          a single MERGED multi-select chip list (observation presets + the former
          reaction labels). Everything is stored in observation_chips (the
          canonical multi column). A legacy session_blocks.reaction_type is folded
          into this selection on load (shown as a selected chip) and migrated into
          observation_chips on save: the value is preserved, never a separate
          single-select row. Multiple findings may be selected together. */}
      <div className="flex flex-col gap-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        <div>
          <span className="text-sm font-medium">
            {OBSERVATIONS_RESPONSE_HEADING}
          </span>
          <p className="text-xs text-neutral-500">
            {OBSERVATIONS_RESPONSE_HELPER}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {MERGED_OBSERVATION_CHIPS.map((c) => {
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
                    ? "rounded-full bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-neutral-900"
                    : "rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs text-neutral-700 hover:border-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-900"
                }
              >
                {selected ? c : `+ ${c}`}
              </button>
            );
          })}
        </div>
        {/* Chip confidence (Chloe): show exactly which findings are selected and
            will be saved, adjacent to the chips, so a tap visibly "takes". */}
        <SelectedObservations chips={draft.observationChips} />
        {/* Legacy per-area response note (reaction_notes): preserved + editable
            only when one already exists, so old data is never lost. */}
        {draft.reactionNotes.trim() !== "" && (
          <textarea
            rows={2}
            value={draft.reactionNotes}
            onChange={(e) => update("reactionNotes", e.target.value)}
            aria-label="Legacy response note"
            className="w-full resize-y rounded-md border border-neutral-300 bg-white px-3 py-3 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
          />
        )}
        {/* Additional notes, one large free-text box directly beneath the merged
            chip list. ~8 rows, >=12rem, full-width + vertically resizable, safe at
            390px; multiline preserved verbatim. */}
        <label className="flex flex-col gap-1">
          <SectionLabel>
            {ADDITIONAL_NOTES_HEADING}
          </SectionLabel>
          <textarea
            rows={8}
            value={draft.comments}
            onChange={(e) => update("comments", e.target.value)}
            data-testid="additional-notes"
            placeholder="Add any details not covered by the findings above"
            className="w-full min-h-[12rem] resize-y rounded-md border border-neutral-300 bg-white px-3 py-3 text-base leading-relaxed outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
          />
          <span className="text-xs text-neutral-500">
            {ADDITIONAL_NOTES_HELPER}
          </span>
        </label>
      </div>

      {/* PR #199 (Chloe iPad retest): the per-area next-visit and
          caution inputs are gone. The session-level note on the
          session page is the ONE place to write next-visit
          instructions (it can name specific areas). The draft still
          carries any previously saved caution flag/note and the save
          payload still round-trips them, so old area-level caution
          data is never lost and keeps rendering in the From last
          visit summaries. */}

      {/* THE RESUMED SAVE'S ANSWER (A1b, Codex #922 4305312331). A reload
          raises a question, not a retry: this is where it is answered, and
          "already saved" is a plain statement rather than an error. */}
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
            onClick={closeForm}
            className="mt-2 underline"
            data-testid="initial-save-already-saved-close"
          >
            Close
          </button>
        </div>
      )}

      {/* THE RECOVERY CHOICE (ops01's ruling on #922 4307515255).

          A key kept silently would let a later Add whose values happen to
          match the abandoned save be ABSORBED, suppressing an area she meant
          to create. So the unsettled answer is not resolved by guessing from
          the values - it is put to her, and neither option asks her to change
          one. */}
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

      {(error ?? multiplexNotice) && (
        <p className="text-sm text-red-600 dark:text-red-400" role="alert">
          {error ?? multiplexNotice}
        </p>
      )}

      <div ref={saveRootRef} className="flex flex-wrap items-center gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        <button
          type="button"
          onClick={submit}
          // HELD WHILE THE RESUMED QUESTION IS OPEN. Committing a second save
          // before the claim read lands is the one outcome this must not
          // allow, and once the answer is "saved" there is nothing to save.
          //
          // AND WHILE THE RECOVERY CHOICE IS UNANSWERED. Saving before she
          // has said whether this is the earlier save or a new area would
          // decide it for her - either absorbing an area she meant to create,
          // or duplicating one she did not (ops01's ruling on #922
          // 4307515255).
          disabled={
            pending ||
            resume.state === "checking" ||
            resume.state === "saved" ||
            resumeChoicePending ||
            resumedNeedsSettings ||
            resumedUnconfirmed ||
            // HELD WHILE A MACHINE REVISION IS UNRESOLVED (Codex, #1205
            // 4401466832). On an existing block this button saves the AREA and
            // closes the form, which unmounts the entry and discards the
            // retained retry key of a machine save whose answer was lost; if
            // that save had committed, re-entering the settings appends a
            // duplicate immutable capture. It is NOT the recovery for that
            // save - the entry's own "Try saving again" is - so freezing it
            // does not strand her. The create-mode flag is deliberately NOT
            // here: there, pressing Save again unchanged IS the recovery.
            revisionUnresolved ||
            // And while a saved area's machine choice is being written.
            identityWritePending ||
            // And while the MultiPlex choice is still loading (a Save now would save the previous machine).
            multiplexLoad === "loading"
          }
          data-testid="save-treatment-area"
          className="rounded-md bg-neutral-900 px-5 py-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {pending ? "Saving…" : multiplexLoad === "loading" ? "Loading MultiPlex…" : "Save settings block"}
        </button>
        {/*
          CANCEL IS FROZEN WHILE THE SAVE'S OUTCOME IS UNKNOWN
          (Codex, #860 4301633049).
          It was disabled only on `pending`, so the moment the lost response
          cleared `pending` this button was live again - and it is the one
          control that destroys the retry key rather than changing the
          payload. `onCancel` closes the form, `saveUnresolved` and
          `pendingSaveKey` go with it, and the next save mints a NEW key: if
          the first attempt had committed, that is a second immutable
          treatment area for one treatment.

          THIRD CONTROL, SAME INVARIANT. The draft setter was frozen in round
          5, the machine and mode pickers in round 12, and this is the
          dismissal. A control that can discard the key belongs inside the
          freeze the key depends on, whether it edits the payload or not.

          THE SAVE BUTTON STAYS LIVE, which is what keeps this from being a
          trap: pressing Save again, unchanged, is the recovery, and the
          message above says so.
        */}
        <button
          type="button"
          onClick={closeForm}
          // EITHER unresolved save freezes dismissal. Round 14 wired this
          // to `saveUnresolved` alone — the CREATE-mode flag — so on an
          // existing block, where the panel records directly, Cancel stayed
          // live through an unresolved REVISION save and unmounting the
          // entry discarded its retry key (Codex, #860 4302176844).
          // AND IT WAITS FOR A LOOKUP THAT IS ALREADY IN FLIGHT. Dismissing
          // the form mid-read would discard the answer; the read is one round
          // trip, so waiting costs her nothing and protects the identity
          // (Codex, #922 4305431336).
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
      </div>
    </div>
  );
}

/** The server replaces this with the conversion key; it is never a real key. */
const CONVERT_KEY_PLACEHOLDER = "replaced-by-the-server";

/** HON-8: the quiet inline line while MultiPlex is chosen on a saved area. It is not a gate: nothing waits on it, and nothing is written until Save. */
function InPlaceSummary({ notice, onContinue }: { notice: string | null; onContinue: () => void }) {
  return (
    <div data-testid="multiplex-inplace-summary" className="flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400">
      <p className="font-medium">{MULTIPLEX_INPLACE_SUMMARY_TITLE}</p>
      <p>{MULTIPLEX_INPLACE_SUMMARY_BODY}</p>
      {notice && (
        <div className="flex flex-col gap-2 text-sm text-neutral-900 dark:text-neutral-100">
          <p role="status" data-testid="multiplex-convert-notice" className="font-medium">{notice}</p>
          <button type="button" data-testid="multiplex-convert-continue" onClick={onContinue} className="min-h-11 self-start rounded-md border border-neutral-400 px-4 text-sm font-medium">OK</button>
        </div>
      )}
    </div>
  );
}
