"use client";

import { machineModelLabel } from "@/lib/machines/display-name";
import { recordedSummary } from "@/lib/machines/recorded-count";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Preselect } from "@/lib/machines/preselect";
import { pickerUnits } from "@/lib/machines/picker-entries";
import { LEGACY_MACHINE_OPTION_VALUE } from "@/lib/machines/legacy-machine";

import { unsupportedModes } from "@/lib/machines/unsupported-modes";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SectionLabel } from "@/components/ui/section-label";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import {
  initialSelection,
  restoredSelection,
  selectionRequested,
  selectionSettled,
  unusableSelection,
  type SelectionState,
} from "@/lib/machines/selection-state";
import {
  NO_PERSISTENCE,
  type PersistenceCapability,
} from "@/lib/machines/selection-store";
import type {
  ReadingSubmission,
  RecordedReading,
} from "@/lib/machines/machine-queries";
import { LocalDraftRegistry, useDraftView, useHasDraftRegistry } from "./draft-registry";
import { MachineReadingEntry } from "./machine-reading-entry";
import { MachinePriorSetup } from "./machine-prior-setup";
import { MachineRecordedSetups } from "./machine-recorded-setups";
import {
  MachineSettingDraft,
  type ParkedSettingDraft,
  MachineSettingDraftReset,
} from "./machine-setting-draft";
import type { GroupSubmission } from "@/lib/machines/setting-groups";
import type { PendingSetupIdentity } from "@/lib/machines/pending-setup";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import { profileById } from "@/lib/machines/catalogue";
import { nativeFieldGroups } from "@/lib/machines/charting";
import { OWNER_INPUT_REQUEST } from "@/lib/machines/owner-input-copy";
import { profileProvenance } from "@/lib/machines/profile-provenance";
import {
  selectableDevices,
  supportedModes,
  type SelectionScope,
  type StudioDevice,
} from "@/lib/machines/selection";

// MPX-03 mount. The machine-first panel that heads treatment setup.
//
// WHAT IT DOES TODAY, AND WHY IT CLAIMS NO MORE. The practitioner picks the
// physical studio machine before entering settings, and the panel then shows
// that exact model's own fields, under the machine's labels and units, in the
// machine's grouping. Models whose evidence is incomplete are listed with the
// reason they are withheld, because a picker that silently omits a studio's
// actual machine looks broken, while one that offers it would be claiming
// verification nobody did.
//
// IT IS A DISPLAY SURFACE, NOT A SECOND RECORD. It renders the field contract;
// it does not collect readings. That is deliberate rather than unfinished: the
// readings columns are MPX-02 work, and a clinical form that accepted numbers
// and then discarded them would be worse than one that does not ask. The
// existing charting fields below this panel remain the record and are untouched.
//
// THREE STATUSES ARE STATED IN THE UI ITSELF, not just in this comment:
// whether any model is selectable, whether the choice is remembered between
// visits, and whether anything here is stored. All three are currently
// negative, and saying so is the point - see `PersistenceStatus` below.
//
// Server-safe to render: `useState` has an initial value, so
// `renderToStaticMarkup` produces the real markup the tests assert on.

export type MachineFirstSetupPanelProps = {
  /**
   * The studio's registered physical machines. There is no device registry
   * table yet, so the host surface passes none and the panel says so.
   */
  devices?: readonly StudioDevice[];
  /**
   * Which practitioner in which studio. `null` when the host surface does not
   * know - which is the case in the session charting form today, since
   * BlockSetupForm receives neither id.
   */
  scope?: SelectionScope | null;
  /** Pre-selected device, so a server render can show the chosen state. */
  initialDeviceId?: string | null;
  /**
   * The remembered MODE, which the loader resolves and nothing used.
   *
   * Without it the panel always took `activeModes(profile)[0]`, so for any
   * profile with more than one active mode it rendered and RECORDED the wrong
   * field contract - the practitioner's remembered choice was resolved on the
   * server and then discarded (Codex, 15cc6c99).
   */
  initialModeKey?: string | null;
  /**
   * A stored machine that CANNOT be used, with the reason, when the server
   * resolved one. Mutually exclusive with `initialDeviceId`: the loader sets
   * one or the other, never both, because a selection is either usable or it
   * is this. Supplying it shows nothing chosen AND says why, instead of
   * leaving the practitioner with an empty picker and a status line claiming a
   * machine is remembered (Codex, 1a39a51f).
   */
  unavailableSelection?: { deviceId: string; reason: string } | null;
  /**
   * The unit this client's last recorded setup used, offered when nothing is
   * chosen. An OFFER: nothing is selected or remembered until she accepts it.
   */
  suggestedMachine?: { deviceId: string; displayName: string } | null;
  /**
   * The unit and mode the block's last saved capture used, for a reopened
   * visit. Seeds the selection and the mode; the STORED fact stays whatever the
   * practitioner remembered, so reopening never claims or changes it.
   */
  restoredSelection?: { deviceId: string; modeKey: string } | null;
  /**
   * Recorded unit id -> the studio's name for it, for next-visit guidance.
   * Resolved on the server, where retired units are visible.
   */
  unitNames?: Readonly<Record<string, string>>;
  /** Injectable for tests and for a future studio-scoped catalogue. */
  catalogue?: readonly MachineProfile[];
  /**
   * What the backing store can actually do. The default is the truth on the
   * server today: nothing persists. A test double passes its own capability so
   * a test-store render can never read as production persistence.
   */
  persistence?: PersistenceCapability;
  /**
   * Set when there is nothing to offer and the reason is worth showing - an
   * empty studio and an unreadable inventory are different situations.
   */
  inventoryReason?: string | null;
  /** The platform rollout could not be read: said beside the choices even when the studio has another machine (an empty list already says it through inventoryReason). */
  rolloutNotice?: string | null;
  /** Reports the display label of the unit's model now chosen (machineModelLabel), or null. DISPLAY ONLY: read by the New view's "This visit" card. */
  onChosenModel?: (model: string | null) => void;
  /** The ONE-CHOICE PRESELECT (New view): used only as the INITIAL state, and only when no restored, remembered or unavailable selection applies. */
  onlyChoice?: Preselect;
  /** The treatment block being charted. Entry is impossible without it. */
  blockId?: string | null;
  /**
   * Collect settings in CREATE mode, before any block exists.
   *
   * SUPPLIED ONLY BY A HOST THAT CAN CARRY THEM. Without it the panel shows
   * the model's field contract read-only, exactly as before, because there is
   * nowhere to put a reading - and a form that collected one would have to
   * discard it. With it, the host's own Save writes the area and these
   * settings in one transaction through `create_block_with_initial_setup`.
   */
  /** The host form's save is unresolved, so the create-mode draft is frozen. */
  settingDraftFrozen?: boolean;
  onSettingDraft?: (
    draft: {
      groups: GroupSubmission[];
      blocking: string | null;
    /**
     * WHAT THE READINGS MEAN - device, profile, version and mode.
     *
     * Supplied by the PANEL rather than by the collector, which knows the
     * profile and the mode but not which physical unit is chosen. The host
     * needs all four: a draft typed under one machine and saved under
     * another is numbers she never read off anything, and
     * `pending-setup.ts` refuses exactly that comparison.
     */
      identity: PendingSetupIdentity;
    } | null,
  ) => void;
  /** Owner-only affordances appear only when the SERVER says so. */
  canManageMachines?: boolean;
  /** The studio's most recent recorded setup, for next-visit prep. */
  priorSetup?: RecordedReading[];
  /**
   * What is ALREADY RECORDED against this block.
   *
   * Closes the defect that a recorded capture was permanent and invisible:
   * after a page load the only thing she saw was nothing, so her options were
   * to re-record - appending a second immutable capture - or to guess.
   */
  recordedSetup?: RecordedReading[];
  /**
   * The next-visit GUIDANCE read failed, as distinct from this client having
   * no previous treatment. Same rule as the field below, different surface
   * and quieter copy: that one prevents a duplicate immutable capture, this
   * is reference she can work without.
   */
  priorSetupUnavailable?: boolean;
  /**
   * The recorded-captures read FAILED. Forwarded rather than flattened: an
   * empty list and an unreadable one must not look alike on this surface
   * (Codex, #860 4290452722).
   */
  recordedSetupUnavailable?: boolean;
  /**
   * The host holds further saves: the recorded settings shown are STALE because the refresh after a confirmed save failed,
   * and a later save would be a revision made against a baseline she is not looking at. The server compares only the SET of group keys
   * (`recordedGroupsMoved`), which a same-group revision does not change, so it cannot refuse this; the panel blocks until a reload.
   */
  submissionBlocked?: boolean;
  /**
   * Persists the chosen machine as this practitioner's default. Supplied by
   * the connected wrapper.
   *
   * WHY THIS PROP EXISTS. The buttons below used to call `setDeviceId` and
   * nothing else, so a choice lived only in React state: the panel reported
   * `data-persistence="database"` while the database default never changed,
   * and a refresh silently restored the previous selection. The store and the
   * action were both correct and tested - the UI simply never called them
   * (Codex, 9c6fbbe5).
   *
   * Passing `null` forgets the selection, which is the "Change machine" path.
   */
  onSelectMachine?: (choice: {
    deviceId: string | null;
    modeKey: string | null;
    /** The existing charting workflow was chosen: no unit, no mode. */
    legacy?: boolean;
  }) => Promise<{
    ok: boolean;
    error?: string;
    /** The AREA'S OWN identity write was refused: the stored machine is unchanged, so the pick must be undone. */
    reverted?: boolean;
    /**
     * A refusal that FOLLOWED an adoption: an earlier unconfirmed pick was settled (the database holds it) before this one was refused,
     * so "the previous machine" this panel remembers is no longer the stored one. The panel moves to THIS machine instead;
     * without it the picker and the readings form disagreed with the confirmed identity.
     */
    fallback?: { deviceId: string | null; modeKey: string | null; legacy: boolean };
  }>;
  /**
   * The existing charting workflow (the studio's xCell) as one more choice in
   * THE selector, so there is one control for one decision. Offered only when
   * the server says this studio has that workflow's history.
   */
  legacyMachine?: { profileId: string; label: string } | null;
  /**
   * MultiPlex as a MODE of the one xCell choice (HON-71): the studio's usable xCell Pur unit, present only when the server found the
   * contract published. The unit is never listed as a second xCell; picking MultiPlex under xCell selects it, picking the existing
   * settings returns to the existing workflow. Null means nothing about the xCell choice changes.
   */
  multiplexRoute?: { deviceId: string; modeKey: string; unspecified?: boolean } | null;
  /** the pending MultiPlex request is the click that opened this panel, so it is applied on mount. */
  applyRequestOnMount?: boolean;
  multiplexReadingsHost?: HTMLDivElement | null;
  /**
   * The host form's MULTIPLEX pick in its ONE Mode control (there is no second selector here). Each pick bumps `seq`: `want` true
   * binds this NEW area to the routed unit, false returns it to the existing xCell workflow. Acted on only when the sequence changes.
   */
  multiplexRequest?: { seq: number; want: boolean } | null;
  /** EXACTLY ONE per `want` request this panel handles: applied, or refused (not routable, a saved area, frozen, or the choice threw). Never silent. */
  onMultiplexOutcome?: (seq: number, outcome: "applied" | "not_applied") => void;
  /** The area was saved as that workflow: open on it. */
  initialLegacyChosen?: boolean;
  /** A saved area that already holds xCell Pur readings: native machines are listed but cannot be chosen. */
  nativeLocked?: boolean;
  /** HON-8: a legacy area being switched to MultiPlex in place: the other native machines stay disabled, but the 'add a new area' note is not shown. */
  hideNativeLockedNote?: boolean;
  /** Where typed native readings are parked per machine and mode. The host may own it so the readings survive a remount of this panel (a switch back and forth between MultiPlex and another mode). */
  parkStore?: { current: Map<string, ParkedSettingDraft> };
  /**
   * The unit stored on the area's own record (its studio_machine_id), or null. This, not the panel's current pick, decides that a saved
   * area is native when its unit is no longer selectable.
   */
  savedDeviceId?: string | null;
  /** The mode stored on the area's own record, or null when it holds a unit without one (migration 0301 allows that). */
  savedModeKey?: string | null;
  /**
   * What kind of machine is in force, so the host form can show ONLY that
   * machine's fields: the existing fields for `legacy` and `none`, none of the
   * overlapping legacy ones for `native`.
   */
  onKindChange?: (kind: "none" | "legacy" | "native") => void;
  /**
   * The machine and mode IN FORCE after every resolution, including the one
   * the panel makes on its own from a remembered, restored or suggested
   * choice. The host needs it because a machine the panel SHOWS must be the
   * machine the area SAVES; reporting only explicit picks left an
   * auto-selected machine on screen that the save never carried.
   */
  onResolvedChoice?: (
    choice:
      | { deviceId: string; modeKey: string; legacy?: false }
      | { deviceId: null; modeKey: null; legacy: true }
      | null,
  ) => void;
  /**
   * Records ONE SAVE - every settings group at once. Supplied by the connected
   * wrapper.
   *
   * It used to record one GROUP, and the entry form looped. The command is
   * atomic now, so the save is one call and a partial outcome is unreachable.
   */
  onRecord?: (input: {
    blockId: string;
    machineId: string;
    modeKey: string;
    idempotencyKey: string;
    groups: Array<{
      /**
       * EXACTLY ONE OF THE TWO (Codex, #860 4305780322). Forwarded unchanged:
       * the entry decided which kind of group each one is, and this panel has
       * no business reinterpreting an identity on its way through.
       */
      groupKey: string | null;
      newGroupRef: string | null;
      channels: number[];
      readings: ReadingSubmission[];
    }>;
    /**
     * The recorded group keys the entry's draft was built from, for the
     * staleness refusal (Codex, #860 4305780322). Forwarded unchanged; the
     * comparison is the action's.
     */
    expectedGroupKeys?: string[];
  }) => Promise<{
    ok: boolean;
    error?: string;
    captures?: number;
    written?: number;
    reused?: boolean;
  }>;
};

/** Every profile a practitioner might expect to see, with its real status. */
/**
 * The models this catalogue withholds, with the reason each is withheld.
 *
 * EXPORTED, though this file no longer renders it. The treatment form used to
 * list all eleven entries with their full evidence reasons, which Sam's
 * screenshot rejected as procurement detail in the middle of charting - but
 * the data is correct and someone deciding what to REGISTER needs exactly
 * this. It belongs on an owner or support machine-readiness surface, and this
 * is the seam for it (#860 6156583955).
 *
 * tests/components/machine-first-setup-panel.test.ts asserts both halves: that
 * charting does not render it, and that this still returns it.
 */
export function withheld(catalogue: readonly MachineProfile[]) {
  return catalogue
    .filter((p) => p.availability !== "active")
    .map((p) => ({
      key: p.profileId,
      name: machineModelLabel(p),
      availability: p.availability,
      reason: p.availabilityReason ?? "Not offered for new capture.",
      openQuestions: p.openQuestions.length,
    }));
}

function MachineFirstSetupPanelImpl({
  devices = [],
  scope = null,
  initialDeviceId = null,
  initialModeKey = null,
  catalogue = MACHINE_CATALOGUE,
  persistence = NO_PERSISTENCE,
  inventoryReason = null,
  rolloutNotice = null,
  onChosenModel,
  onlyChoice = null,
  blockId = null,
  canManageMachines = false,
  priorSetup = [],
  recordedSetup = [],
  priorSetupUnavailable = false,
  recordedSetupUnavailable = false,
  submissionBlocked = false,
  onSettingDraft,
  settingDraftFrozen = false,
  unavailableSelection = null,
  suggestedMachine = null,
  restoredSelection: restored = null,
  unitNames = {},
  onSelectMachine,
  legacyMachine = null,
  multiplexRoute = null,
  applyRequestOnMount = false,
  multiplexReadingsHost,
  multiplexRequest = null,
  onMultiplexOutcome,
  initialLegacyChosen = false,
  nativeLocked = false,
  hideNativeLockedNote = false,
  parkStore,
  savedDeviceId = null,
  savedModeKey = null,
  onKindChange,
  onResolvedChoice,
  onRecord,
}: MachineFirstSetupPanelProps) {
  // SELECTION, STORED FACT AND NOTE MOVE TOGETHER, under one rule.
  //
  // They were three independent useState calls, and the status line was wrong
  // twice because two of them drifted apart: `deviceId` is optimistic and
  // `persistedDeviceId` is not, so every branch of `chooseDevice` had to
  // remember which was which. The rule now lives in lib/machines/selection-state,
  // where it has an exhaustive truth table, and this component only applies it.
  // That module's header records both failures.
  /**
   * THE LATEST SELECTION WRITE. Overlapping picks are ordinary - she taps one
   * machine, changes her mind, taps another - and the two requests can finish
   * in either order. Every completion used to be applied, so an earlier one
   * finishing last restored the older device as selected AND persisted.
   *
   * A ref, not state: it must be readable by a handler that started before
   * the newer pick, and bumping it must not re-render.
   */
  const selectionRequestRef = useRef(0);
  /**
   * A SELECTION WRITE IS IN FLIGHT.
   *
   * THE TOKEN ALONE WAS NOT ENOUGH, and the second review said so plainly:
   * it runs AFTER `onSelectMachine` has already committed, so discarding the
   * stale answer only fixes the panel. The older write still reached
   * `set_own_default_machine`, so the UI showed her latest choice until a
   * reload brought the older one back (Codex, #860 4296709037, then
   * 4297032722 on the half-fix).
   *
   * Overlapping writes cannot be ordered from here - the client does not
   * control which request the database serves first - so they are not
   * allowed to overlap. The picker is disabled for the duration, which is
   * also the honest thing to show: the choice is not yet made.
   */
  const [selectionPending, setSelectionPending] = useState(false);
  /**
   * A REVISION SAVE'S OUTCOME IS UNKNOWN: read from the host's registry (draft-registry.tsx), where the reading entry reports it as a LEVEL
   * and removes it when it unmounts, so the hold cannot outlive the entry that owned it and cannot be dropped by this panel's own re-render
   * (the old local state, its report effect and the release on `recordedSetupUnavailable` are gone). It is a hold on the identity controls
   * and on the host's Cancel and Save, because each of them can unmount the entry and with it the retry key.
   */
  const { anyUnresolved: revisionUnresolved } = useDraftView();
  // EITHER SAVE PATH FREEZES THE IDENTITY. The machine and the mode are
  // part of the payload both digests are bound to, and switching away can
  // unmount the component holding a retry key.
  const identityFrozen = settingDraftFrozen || revisionUnresolved;
  const [selection, setSelection] = useState<SelectionState>(() =>
    restored
      ? restoredSelection(
          restored.deviceId,
          unavailableSelection?.deviceId ?? initialDeviceId,
        )
      :
    // A stored machine that cannot be charted on is NOT a selection, but it is
    // still stored, and the reason has to be visible. `unusableSelection`
    // keeps all three facts straight; see lib/machines/selection-state.
    unavailableSelection
      ? unusableSelection(unavailableSelection.deviceId, unavailableSelection.reason)
      : initialDeviceId == null && onlyChoice?.kind === "native"
        // A PRESELECT IS NOT A REMEMBERED CHOICE: it selects the only unit and claims nothing is stored.
        ? restoredSelection(onlyChoice.deviceId, null)
        : initialSelection(initialDeviceId),
  );
  const deviceId = selection.selected;
  const selectionNote = selection.note;
  // THE MODE IN FORCE. Seeded from the remembered one; falls back to the
  // profile's first active mode, which is all this used to do.
  const [modeKey, setModeKey] = useState<string | null>(
    restored ? restored.modeKey : initialModeKey,
  );
  // How many readings this panel has actually saved in this mount. Drives the
  // "Readings from this panel" line, which previously claimed "nothing" even after a save.
  const [savedCount, setSavedCount] = useState(0);
  // The recorded list as it stood when this visit last saved: while the host still passes THAT array, its refresh has not landed.
  const [savedAgainst, setSavedAgainst] = useState<{ list: typeof recordedSetup } | null>(null);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const [legacyChosen, setLegacyChosen] = useState(
    (initialLegacyChosen || (onlyChoice?.kind === "legacy" && !restored && !unavailableSelection && initialDeviceId == null)) && legacyMachine !== null,
  );
  // The route applies only beside the existing xCell choice (never a second xCell on its own).
  const xcellRouted = multiplexRoute !== null && (legacyMachine !== null || multiplexRoute.unspecified === true);
  // The route's unit is the inert placeholder: no machine is shown as chosen, no legacy option stands in for it.
  const routedUnspecified = multiplexRoute?.unspecified === true;
  /**
   * Choose (or clear) the machine.
   *
   * A failed persist must be VISIBLE: the choice still applies to this block,
   * but it will not survive a reload, and saying nothing is what made the old
   * behaviour look like it had worked.
   */
  const chooseDevice = async (next: string | null, legacy = false) => {
    // A SAVED AREA'S PICK IS WRITTEN FIRST AND APPLIED AFTER. The record can refuse it (a clear,
    // a stale tab), and moving the panel first unmounts the reading entry, so a refusal remounted it EMPTY and the typed
    // readings were gone. Nothing a refusal could undo is changed, cleared or unmounted until the write settles. A new
    // area writes nothing here, so its pick stays immediate.
    const writeFirst = Boolean(blockId && onSelectMachine);
    // What was in force before this pick, for a refusal that leaves the stored machine unchanged.
    const before = { deviceId, legacy: legacyChosen, modeKey };
    // THE MODE IS RESET TO THE NEW DEVICE'S OWN FIRST MODE. Carrying the
    // previous one over would persist a key from a different profile, which
    // means nothing - a mode exists only within the profile that declares it.
    const nextPick =
      next === null ? undefined : choosable.find((s) => s.device.deviceId === next);
    const nextMode = nextPick
      ? (supportedModes(nextPick.device, nextPick.profile)[0]?.key ?? null)
      : null;
    if (!writeFirst) {
      setLegacyChosen(legacy);
      setModeKey(nextMode);
      // Step 1: the optimistic move, so the form stays responsive.
      setSelection((prev) => selectionRequested(prev, next));
    }
    // Step 2: the acknowledged outcome. `null` means no persister is wired,
    // which is NOT the same as a successful write and must not be reported as
    // one - `selectionSettled` is what keeps those apart.
    // Step 2: the acknowledged outcome, APPLIED ONLY IF THIS IS STILL THE
    // LATEST REQUEST. Two picks in quick succession overlap, and the server
    // answers in whatever order it finishes: without this, an earlier
    // request completing last restored the OLDER device as both selected and
    // persisted, so the panel and the stored selection both disagreed with
    // what she last chose (Codex, #860 4296709037).
    const token = ++selectionRequestRef.current;
    setSelectionPending(true);
    let write: Awaited<ReturnType<NonNullable<typeof onSelectMachine>>> | null = null;
    try {
      write = onSelectMachine
        ? await onSelectMachine({
            deviceId: next,
            modeKey: nextMode,
            ...(legacy ? { legacy: true } : {}),
          })
        : null;
    } catch {
      // A REJECTION IS A FAILED WRITE, not an absence of one.
      //
      // `finally` cleared the pending flag but the throw skipped
      // `selectionSettled` entirely, so the optimistic choice stayed on
      // screen with NO failure note while the database still held the
      // previous default — and a reload silently restored the old machine
      // (Codex, #860 4299408386). An unreachable server is the ordinary
      // case here, not an exotic one.
      //
      // Settled as `{ ok: false }` so it travels the SAME path a refusal
      // does: one definition of "the write did not happen", not two.
      write = {
        ok: false,
        error: "That did not save.",
        // A saved area's pick is applied only after its write: a THROWN write (a server failure, not a refusal) left
        // the record unchanged as far as this panel knows, so the panel must not move.
        ...(writeFirst ? { reverted: true } : {}),
      };
    } finally {
      // CLEARED EVEN ON A THROW, or one failed write leaves the picker dead
      // for the rest of the treatment.
      setSelectionPending(false);
    }
    if (token !== selectionRequestRef.current) return;
    if (write && write.ok === false && write.reverted) {
      // The record still holds the previous machine: the panel stays on it (or goes back to it), with the reason said.
      // A saved area's pick is written BEFORE anything moves (writeFirst), so a refusal has cleared nothing and there is
      // nothing to give back; restoring typed values here would put hidden legacy fields under a native machine.
      if (write.fallback) {
        setLegacyChosen(write.fallback.legacy);
        setModeKey(write.fallback.modeKey);
      } else if (!writeFirst) {
        setLegacyChosen(before.legacy);
        setModeKey(before.modeKey);
      }
      setSelection((prev) => ({
        selected: write.fallback ? write.fallback.deviceId : before.deviceId,
        persisted: prev.persisted,
        note: write.error ?? "That did not save.",
      }));
      return;
    }
    if (writeFirst) {
      setLegacyChosen(legacy);
      setModeKey(nextMode);
    }
    setSelection((prev) => selectionSettled(prev, next, write));
  };

  /**
   * Choose the MODE on the machine already chosen.
   *
   * Routed through the same rule as the device, so a failed persist is
   * reported the same way rather than silently kept: the mode applies to this
   * block either way, but it will not survive a reload.
   */
  const chooseMode = async (key: string) => {
    // WRITE FIRST, APPLY AFTER, as for the device: the mode is part of the entry's key, so moving
    // it before the write settles remounts the reading entry and a refusal then throws the typed readings away.
    const writeFirst = Boolean(blockId && onSelectMachine);
    if (!writeFirst) {
      setModeKey(key);
      setSelection((prev) => selectionRequested(prev, deviceId));
    }
    // SAME TOKEN AS THE DEVICE PICK, deliberately: a mode change and a device
    // change are both writes to one stored selection, so a stale mode
    // completion must not land after a newer device pick either. Two counters
    // would let exactly that through.
    const token = ++selectionRequestRef.current;
    setSelectionPending(true);
    let write: Awaited<ReturnType<NonNullable<typeof onSelectMachine>>> | null = null;
    try {
      write = onSelectMachine
        ? await onSelectMachine({ deviceId, modeKey: key })
        : null;
    } catch {
      // Same rule as the device pick: a rejection is a failed write, and on a saved area it changed nothing here.
      write = {
        ok: false,
        error: "That did not save.",
        ...(writeFirst ? { reverted: true } : {}),
      };
    } finally {
      setSelectionPending(false);
    }
    if (token !== selectionRequestRef.current) return;
    if (write && write.ok === false && write.reverted) {
      if (write.fallback) {
        setLegacyChosen(write.fallback.legacy);
        setModeKey(write.fallback.modeKey);
      } else if (!writeFirst) setModeKey(modeKey);
      setSelection((prev) => ({
        selected: write.fallback ? write.fallback.deviceId : prev.selected,
        persisted: prev.persisted,
        note: write.error ?? "That did not save.",
      }));
      return;
    }
    if (writeFirst) setModeKey(key);
    setSelection((prev) => selectionSettled(prev, deviceId, write));
  };

  // Only a real scope can produce a selectable list, because a device belongs
  // to a studio and the filter is studio-scoped. Without identity the panel
  // shows the catalogue status and nothing else, rather than guessing.
  const selectable = scope ? selectableDevices(scope, devices, catalogue) : [];
  // the MultiPlex route's "Machine not specified" placeholder can be CHOSEN (by the Mode control) but is never LISTED: the picker, its
  // count and its hints read `selectable`, which excludes it.
  const routeUnit = (() => {
    if (!scope || !multiplexRoute?.unspecified) return null;
    const d = devices.find((x) => x.deviceId === multiplexRoute.deviceId && x.isUnspecified === true && x.studioId === scope.studioId);
    const profile = d ? profileById(d.profileId, catalogue) : null;
    return d && profile && profile.availability === "active" && d.profileVersion === profile.version ? { device: d, profile } : null;
  })();
  const choosable = routeUnit ? [...selectable, routeUnit] : selectable;
  const chosen = legacyChosen
    ? null
    : (choosable.find((s) => s.device.deviceId === deviceId) ?? null);
  // A MODE KEY IS ONLY MEANINGFUL WITHIN ONE PROFILE, so an unrecognised one
  // falls back rather than blanking the panel: a remembered mode can outlive
  // the machine it was chosen on.
  // FROM THE PHYSICAL UNIT, not the model: a mode gated on an option this
  // device does not have is not a choice, and offering it only to have the
  // capture refused two layers down is worse than not offering it.
  // The existing xCell choice (and a saved legacy block) has no unit, so it reports the picker's own label for it.
  // A SAVED unit that is retired or unavailable is still this area's identity (the panel keeps it through savedUnavailable), so it is
  // reported by the name the panel itself shows for it, not as no machine.
  const chosenModel = legacyChosen
    ? (legacyMachine?.label ?? null)
    : chosen
      ? machineModelLabel(chosen.profile)
      : Boolean(blockId) && savedDeviceId !== null
        ? `${unitNames[savedDeviceId] ?? "Saved machine"} (no longer available)`
        : null;
  useEffect(() => {
    onChosenModel?.(chosenModel);
  }, [onChosenModel, chosenModel]);
  const modes = chosen ? supportedModes(chosen.device, chosen.profile) : [];
  // A MODE KEY THIS UNIT DOES NOT OFFER IS NEVER SHOWN AS A DIFFERENT MODE (Vercel Security Review 01M6VEJJ83G4GZ10DFCKMJAEVP).
  // The old fallback (`?? modes[0]`) made a stored or remembered key that the unit does not offer appear as the unit's FIRST mode, so the
  // panel showed a mode the record does not hold. Only "no key at all" defaults to the first mode; a key that is set but not offered is an
  // explicit UNRESOLVED state with no mode selected, so no reading for that mode can be recorded until a mode is chosen on purpose.
  // A NULL CHECK, NOT TRUTHINESS: an empty-string key is a key that is set and not offered.
  const modeKeySet = modeKey !== null && modeKey !== undefined;
  const modeFound = modeKeySet ? (modes.find((m) => m.key === modeKey) ?? null) : null;
  const modeUnresolved = Boolean(chosen) && modeKeySet && modes.length > 0 && modeFound === null;
  const mode = modeUnresolved ? null : (modeFound ?? modes[0] ?? null);
  const groups = chosen && mode ? nativeFieldGroups(chosen.profile, mode) : [];
  const unsupported = chosen ? unsupportedModes(chosen.profile) : [];
  // TELL THE HOST WHICH KIND OF MACHINE IS IN FORCE, so its form shows only
  // that machine's fields. A chosen native unit with a mode hides the
  // overlapping legacy fields; nothing chosen, or the existing workflow, keeps
  // them exactly as they were.
  //
  // THE KIND COMES FROM THE SAVED IDENTITY, NOT FROM SELECTABILITY. A saved area whose native unit has since
  // been retired (or is otherwise no longer selectable) has no `chosen`, but it is still a native area: reporting "none" exposed the
  // existing legacy fields on it, and a Save could write legacy values onto an area that holds a native identity. The unit stays
  // shown, read-only, as the saved machine, and the legacy fields stay hidden.
  const savedUnavailable = Boolean(blockId) && savedDeviceId !== null && !legacyChosen && chosen === null;
  const machineKind: "none" | "legacy" | "native" = legacyChosen
    ? "legacy"
    : (chosen && mode) || savedUnavailable || modeUnresolved
      ? "native"
      : "none";
  // WHAT SHE TYPED FOR EACH NATIVE IDENTITY, kept in memory while this NEW area is open, so choosing another machine or mode and coming back
  // restores exactly her entries. Never stored. Cleared when the area is saved (a block exists) and dies with the panel.
  const ownParkedNative = useRef(new Map<string, ParkedSettingDraft>());
  const parkedNative = parkStore ?? ownParkedNative;
  const blockIdAtMount = useRef(blockId);
  useEffect(() => {
    // The area has just BEEN SAVED (a block appeared on a panel that mounted without one): what was parked for it dies with the save. A panel that MOUNTS on a saved block is
    // not that event: the in-place MultiPlex switch remounts the panel with the saved block id when the practitioner leaves MultiPlex, and the host-owned store holds the readings
    // typed before the flip, which must come back when they return. The host clears its own store when its form closes.
    if (blockId && !blockIdAtMount.current) parkedNative.current.clear();
  }, [blockId]);
  // THE LAST REQUEST THIS PANEL HAS FINISHED WITH (applied, or dropped for a reason that will not change).
  const handledMultiplexSeq = useRef(applyRequestOnMount ? 0 : (multiplexRequest?.seq ?? 0));
  useEffect(() => {
    if (!multiplexRequest || multiplexRequest.seq === handledMultiplexSeq.current) return;
    // A NEW area only: a saved area keeps the identity it was saved with.
    if (!xcellRouted || !multiplexRoute || blockId) {
      handledMultiplexSeq.current = multiplexRequest.seq;
      if (multiplexRequest.want) onMultiplexOutcome?.(multiplexRequest.seq, "not_applied");
      return;
    }
    // THE FREEZE WINS (Codex P1): a request that arrives while a create is pending or its response is unknown is dropped, never queued,
    // so no click can move the identity under an unresolved save. The host is told it was refused, so it never waits on it.
    if (identityFrozen) {
      handledMultiplexSeq.current = multiplexRequest.seq;
      if (multiplexRequest.want) onMultiplexOutcome?.(multiplexRequest.seq, "not_applied");
      return;
    }
    // A PICK STILL SETTLING (its preference write is in flight) HOLDS the request instead of losing it. Dropping it left the form showing
    // two modes at once with the old machine still chosen, and her next click did nothing visible. The effect re-runs when the pick settles
    // (`selectionPending` is a dependency) and applies the LATEST request; nothing is written for a new area here, so nothing can be
    // moved under an unresolved save (that case is the freeze above).
    if (selectionPending) return;
    handledMultiplexSeq.current = multiplexRequest.seq;
    if (multiplexRequest.want) {
      const seq = multiplexRequest.seq;
      chooseDevice(multiplexRoute.deviceId).then(
        () => onMultiplexOutcome?.(seq, "applied"),
        () => onMultiplexOutcome?.(seq, "not_applied"),
      );
    } else if (deviceId === multiplexRoute.deviceId) void chooseDevice(null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiplexRequest, selectionPending]);
  useEffect(() => {
    onKindChange?.(machineKind);
  }, [machineKind, onKindChange]);
  const resolvedDeviceId = chosen && mode ? chosen.device.deviceId : null;
  const resolvedModeKey = chosen && mode ? mode.key : null;
  useEffect(() => {
    // THE EXISTING WORKFLOW IS A CHOICE TOO. This effect re-fires whenever the
    // host hands a new callback, so reporting nothing for it let a later pass
    // overwrite the host's draft with "none" and the area saved with no
    // machine at all.
    onResolvedChoice?.(
      legacyChosen
        ? { deviceId: null, modeKey: null, legacy: true }
        : resolvedDeviceId && resolvedModeKey
          ? { deviceId: resolvedDeviceId, modeKey: resolvedModeKey }
          : null,
    );
  }, [legacyChosen, resolvedDeviceId, resolvedModeKey, onResolvedChoice]);

  /**
   * onRecord, plus the one side effect the status line needs. Counting here
   * rather than inside MachineReadingEntry keeps the claim and its evidence in
   * the same component: the panel may only say something was recorded if a
   * save it issued actually returned ok.
   */
  const recordAndCount: typeof onRecord = onRecord
    ? async (input) => {
        const out = await onRecord(input);
        if (out.ok) {
          // THE DATABASE'S OWN COUNT where it gave one, and it does. Summing
          // what was SENT is wrong on a reused submission: that call wrote
          // nothing, and the readings it reports are the ones the earlier
          // attempt recorded - which is the true answer and the one this
          // status line must show.
          const written =
            out.written ??
            input.groups.reduce((n, g) => n + g.readings.length, 0);
          setSavedCount((n) => n + written);
          setSavedAgainst({ list: recordedSetup });
        }
        return out;
      }
    : undefined;

  // The visit form owns the layout. Keep the editor under its existing draft provider.
  const placeReadings = (editor: ReactNode) =>
    multiplexReadingsHost && chosen && chosen.device.deviceId === multiplexRoute?.deviceId && mode?.key === multiplexRoute.modeKey
      ? createPortal(editor, multiplexReadingsHost)
      : editor;

  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-900"
      aria-labelledby="machine-first-heading"
      data-testid="machine-first-panel"
    >
      <div className="flex items-baseline justify-between gap-2">
        <SectionLabel as="h3" className="!text-neutral-700 dark:!text-neutral-300">
          <span id="machine-first-heading">Machine</span>
        </SectionLabel>
        {/*
          NO "CHANGE MACHINE" LINK ANY MORE. The dropdown below is always
          visible, so switching is just choosing a different option and
          clearing is choosing "Choose machine". A separate link would be a
          second way to do what the control already does.
        */}
      </div>

      {/*
        THE MACHINE DROPDOWN - compact, labelled, and ALWAYS VISIBLE.
        Sam's correction (19:16, recorded at #860 6156583955): "it should be a
        dropdown to select the machine then each machine's settings show up so
        we can do live charting."

        WHAT IT REPLACED: a row of pills that disappeared once something was
        chosen, with a separate "Change machine" link to get back. For a studio
        with several units that is a worse control than a list, and it hid the
        current choice behind a mode change.

        It lists the studio's own USABLE units - `selectableDevices` already
        excludes retired units, other studios' units, unknown or inactive
        profiles and stale contract versions - with the unit's own name first
        and the model qualifying it, because a studio names its rooms and two
        rooms can hold the same model.

        SHARED CONTROLS, not a hand-rolled select: `fieldControlClass` carries
        the 44px floor, the 16px type that stops iOS zooming on focus, the
        focus ring and the disabled treatment, and `FieldLabel` carries the
        label and required marker. The pills it replaced were hand-rolled at
        about 36px, under DESIGN.md LAW 6.
      */}
      {scope && (
        <FieldLabel
          label="Machine"
          hint={
            selectable.length === 0 && !chosen
              ? (inventoryReason ??
                "No verified machine is available for this studio yet.")
              : undefined
          }
        >
          <select
            className={fieldControlClass()}
            ref={selectRef}
            value={
              legacyChosen || (xcellRouted && !routedUnspecified && deviceId === multiplexRoute?.deviceId)
                ? LEGACY_MACHINE_OPTION_VALUE
                : (deviceId ?? (savedUnavailable ? savedDeviceId : "") ?? "")
            }
            onChange={(e) =>
              e.target.value === LEGACY_MACHINE_OPTION_VALUE
                ? void chooseDevice(null, true)
                : void chooseDevice(e.target.value || null)
            }
            // FROZEN BY THE HOST'S UNRESOLVED SAVE TOO, not only by a
            // selection write in flight.
            //
            // Round 6 froze the reading collector and I reported the
            // invariant closed; `settingDraftFrozen` was never applied to
            // the IDENTITY controls (Codex, #860 4299408376). What that
            // cost: clearing the machine replaces the host's draft with
            // null while the retry key is held, so Save retries down the
            // non-setup `create_block_with_entry` path and duplicates the
            // area if the first request committed. Switching instead
            // changes the payload and the digest refuses the retry.
            //
            // The machine and the mode are PART OF THE PAYLOAD the retry
            // key is bound to. A freeze that covers the readings and not
            // the identity is not a freeze.
            // The legacy option is a choice too: a studio with xCell Pur history and no registered native unit still
            // has something to select.
            disabled={
              (selectable.length === 0 && !legacyMachine) ||
              selectionPending ||
              identityFrozen
            }
            data-testid="machine-select"
          >
            {/*
              THE EMPTY OPTION IS THE EXPLICIT "not chosen" STATE, and it is
              also how a selection is cleared. It stays present after a choice
              so clearing remains reachable.
            */}
            <option value="">Choose machine…</option>
            {pickerUnits(selectable, { legacyOffered: legacyMachine !== null, xcellRouted, currentDeviceId: deviceId })
              // ONE xCell CHOICE: the MultiPlex unit is reached through the xCell entry's mode, never listed as a second xCell.
              // Hidden whenever the existing xCell is offered (even before a route exists), so there is never both; the exception keeps a unit that is
              // already this area's chosen identity visible when no route is active.
              .map(({ device, profile }) => (
              <option key={device.deviceId} value={device.deviceId} disabled={nativeLocked}>
                {device.displayName} — {machineModelLabel(profile)}
              </option>
            ))}
            {savedUnavailable && savedDeviceId !== null && (
              <option value={savedDeviceId} disabled>
                {(unitNames[savedDeviceId] ?? "Saved machine") + " (saved on this area, no longer available)"}
              </option>
            )}
            {legacyMachine && (
              <option value={LEGACY_MACHINE_OPTION_VALUE}>
                {legacyMachine.label}
              </option>
            )}
          </select>
        </FieldLabel>
      )}
      {scope && rolloutNotice && selectable.length > 0 && (
        <p className="text-sm text-amber-800 dark:text-amber-300" role="status" data-testid="machine-rollout-unavailable">
          {rolloutNotice}
        </p>
      )}
      {modeUnresolved && (
        <p className="text-sm text-amber-800 dark:text-amber-300" role="status" data-testid="machine-mode-unresolved">
          {modeKey === ""
            ? "No mode is recorded for this machine on this area. Choose a mode to continue."
            : "Recorded mode not available on this machine. Choose a mode to continue."}
        </p>
      )}
      {savedUnavailable && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400" data-testid="machine-saved-unavailable">
          {unitNames[savedDeviceId as string] ?? "This area's machine"} is saved on this area but is no longer available. Its settings stay as recorded.
        </p>
      )}
      {scope && nativeLocked && !hideNativeLockedNote && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400" data-testid="machine-native-locked">
          {xcellRouted ? "This area already has readings saved in the other xCell modes. Add a new area to chart MultiPlex." : "This area already has xCell Pur readings. Add a new area to chart another machine."}
        </p>
      )}

      {/*
        THE OFFER FROM THE LAST VISIT. Shown only while nothing is chosen and
        only for a unit the picker itself lists, so accepting it goes through
        the ordinary `chooseDevice` path (validation, persistence, failure
        note). It never selects on its own.
      */}
      {scope &&
        suggestedMachine &&
        !deviceId &&
        !unavailableSelection &&
        selectable.some((s) => s.device.deviceId === suggestedMachine.deviceId) && (
          <div
            className="flex flex-wrap items-center gap-2 text-sm"
            data-testid="machine-suggestion"
          >
            <span>Last used for this client: {suggestedMachine.displayName}</span>
            <button
              type="button"
              className="min-h-11 rounded-md border px-3 text-sm"
              disabled={selectionPending || identityFrozen}
              onClick={() => void chooseDevice(suggestedMachine.deviceId)}
              data-testid="machine-suggestion-use"
            >
              Use this machine
            </button>
          </div>
        )}

      {/* PROVENANCE (DEFAULT-PROFILES item 6): which manufacturer source and
          profile version these fields come from, and whether the studio's own
          unit has been confirmed against it. Display only. */}
      {chosen && (
        <ProfileProvenanceNote profile={chosen.profile} />
      )}

      {/* Selection. An empty list is a legitimate answer and says why. */}
      {/*
        THE FAILURE NOTE LIVES ABOVE THE BRANCH, deliberately.
        It used to render only inside the chosen-machine block, so a failed
        CLEAR - which leaves nothing chosen - hid the very error that mattered
        most: the practitioner believes the machine is no longer remembered
        while the database default is still there (Codex, 7cae831b).
      */}
      {selectionNote && (
        <p
          className="text-xs text-amber-700 dark:text-amber-500"
          role="status"
          data-testid="machine-selection-not-remembered"
        >
          {selectionNote}
        </p>
      )}
      {/*
        NO COLLECTOR, NO DRAFT - AND THIS MUST LIVE ABOVE THE BRANCH, for the
        same reason the failure note above it does.
        ------------------------------------------------------------------
        It was nested inside the chosen-machine arm, and from there it could
        never fire on the one case it was written for. Clearing the machine
        takes the `!chosen` arm, so the whole subtree - this component included
        - unmounts, nothing reports, and the host form keeps the non-empty
        draft it was last told about. Press Save then and the readings are
        recorded under the PREVIOUSLY selected machine, as an immutable
        capture: numbers she never read off the unit now chosen, and no unit
        chosen at all (Codex, #860 4288424506).
        ------------------------------------------------------------------
        THE PRECEDENT WAS ALREADY IN THIS FILE, ten lines up: the selection
        note was moved above the branch because rendering it inside the
        chosen-machine block hid a failed CLEAR, which is the identical shape.
        I read that comment, wrote the same defect underneath it, and the
        earlier widening missed it too - it covered switch, mode and retire,
        and clearing to none is a fourth limb.
        ------------------------------------------------------------------
        The condition is unchanged - `!(chosen && mode)` already covered
        "nothing chosen"; only its position was wrong. It renders nothing, so
        sitting here costs nothing.
      */}
      {!blockId && onSettingDraft && !(chosen && mode) && (
        <MachineSettingDraftReset onSettingDraft={onSettingDraft} />
      )}
      {legacyChosen && (
        <p
          className="text-sm text-neutral-600 dark:text-neutral-400"
          data-testid="machine-legacy-chosen"
        >
          {legacyMachine?.label}: use the treatment fields below.
        </p>
      )}
      {selectable.length === 0 && !chosen ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400" hidden={legacyChosen}>
          No verified machine is available to select yet.{" "}
          {!scope
            ? "This surface does not yet know which practitioner and studio is charting, so no machine list can be scoped to it."
            : (inventoryReason ??
              "This studio has no registered machine on a reviewed profile.")}
        </p>
      ) : !chosen ? (
        /*
          NOTHING CHOSEN YET - and the prompt is all this arm needs now.
          The pill row that used to live here is gone: the labelled dropdown
          above is always visible and does the same job better for a studio
          with more than one unit. Keeping both would give the form two
          controls for one decision, which is the "additional conflicting
          set" the assignment rules out (#860 6156583955).
        */
        <p className="text-sm text-neutral-600 dark:text-neutral-400" hidden={legacyChosen}>
          Choose the machine you are working on, and its own settings appear
          here.
        </p>
      ) : (
        <div className="flex flex-col gap-3" data-testid="machine-chosen">
          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
            {xcellRouted && !routedUnspecified && chosen.device.deviceId === multiplexRoute?.deviceId ? legacyMachine?.label : chosen.device.displayName}
            <span className="ml-2 font-normal text-neutral-600 dark:text-neutral-400">
              {xcellRouted && !routedUnspecified && chosen.device.deviceId === multiplexRoute?.deviceId ? "" : machineModelLabel(chosen.profile)}
              {mode ? ` - ${mode.nativeLabel}` : ""}
            </span>
            {/* AN EXPLICIT WAY TO CHANGE IT: takes the practitioner to the one
                selector, so a machine suggested or restored is never a trap. */}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="ml-3"
              disabled={selectionPending || identityFrozen}
              onClick={() => selectRef.current?.focus()}
              data-testid="machine-change"
            >
              Change machine
            </Button>
          </p>

          {/*
            THE MODE PICKER, shown only when the machine offers a choice.
            One active mode needs no control; the heading above already names
            it. More than one and the practitioner must be able to say which,
            because the field contract - the labels, units and precision below
            - is per MODE, not per machine.
          */}
          {/* The picker also renders when the stored mode is unresolved, even on a single-mode unit: the notice says "choose a mode", so a control must exist. */}
          {(modes.length > 1 || modeUnresolved) && (
            <div className="flex flex-col gap-1.5" data-testid="machine-mode-picker">
              <SectionLabel size="caption">Mode</SectionLabel>
              {/*
                THE SHARED PRIMITIVE, not hand-rolled pills.
                My first version was `text-xs py-1.5` with no minimum height -
                about 28px on a touch device, against DESIGN.md LAW 6's 44px
                floor. Button's `sm` size composes CONTROL_COMPACT_FINE_POINTER,
                which keeps the full 44px on every coarse pointer and relaxes to
                32px only behind the repository's explicit `pointer-fine` gate.
                The rule belongs in the primitive; a call site can forget it,
                and this one did (Codex, ebc69ff6).
              */}
              <div className="flex flex-wrap gap-2">
                {modes.map((m) => (
                  <Button
                    key={m.key}
                    type="button"
                    variant={m.key === mode?.key ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => void chooseMode(m.key)}
                    // SERIALISED WITH THE DEVICE PICKER, from one flag: a
                    // mode change and a device change both write the same
                    // stored selection, so letting one start while the other
                    // is in flight is the same race by another route.
                    // Same freeze as the machine picker: the mode is part
                    // of the digest the held retry key is bound to.
                    disabled={selectionPending || identityFrozen}
                    aria-pressed={m.key === mode?.key}
                    data-testid={`machine-mode-${m.key}`}
                  >
                    {m.nativeLabel}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {/* MODES THE MODEL HAS BUT HONE CANNOT CHART YET: shown, with the reason, never hidden and never capturable. */}
          {unsupported.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="machine-unsupported-modes">
              <SectionLabel size="caption">Not supported yet</SectionLabel>
              <ul className="flex flex-col gap-1 text-sm text-neutral-600 dark:text-neutral-400">
                {unsupported.map((u) => (
                  <li key={u.key} data-testid={`machine-unsupported-${u.key}`}>
                    <span className="font-medium text-neutral-800 dark:text-neutral-200">{u.label}</span>
                    {" - unsupported, not capturable. "}
                    {u.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* The machine's own fields, in the machine's own grouping. Rendered
              as the model's contract: label, native unit and the precision the
              record will preserve. No inputs - see the file header. */}
          {/* ENTRY when we know which block is being charted; otherwise the
              field contract as a read-only reference. The panel never collects
              a reading it has nowhere to put. */}
          {/*
            THREE ARMS, and the middle one is new.
              block + a recorder -> record against it (MachineReadingEntry);
              NO block + a host that can carry a draft -> collect it;
              otherwise -> the field contract, read-only.
            The third is unchanged and is still the honest answer when nothing
            can carry a reading: the panel never collects one it has nowhere
            to put.
          */}
          {/*
            THE DRAFT RESET USED TO SIT HERE, and it could not do its job from
            inside this branch. See the hoisted copy above the branch.
          */}
          {placeReadings(!blockId && onSettingDraft && mode ? (
            <MachineSettingDraft
              // Same payload, same freeze — see block-setup-form.
              frozen={settingDraftFrozen}
              // REMOUNTED WHEN THE IDENTITY CHANGES, for the same reason the
              // entry form is: the draft is keyed by group, stage and field
              // and NOT by mode, so two modes sharing a field identity would
              // otherwise let a value typed under one be submitted under the
              // other without being re-read (Codex, ebc69ff6).
              key={`${chosen.device.deviceId}::${chosen.profile.profileId}::${chosen.profile.version}::${mode.key}`}
              profile={chosen.profile}
              mode={mode}
              restore={parkedNative.current.get(`${chosen.device.deviceId}::${chosen.profile.profileId}::${chosen.profile.version}::${mode.key}`) ?? null}
              onPark={(p) => parkedNative.current.set(`${chosen.device.deviceId}::${chosen.profile.profileId}::${chosen.profile.version}::${mode.key}`, p)}
              // THE IDENTITY IS ADDED HERE, where the chosen unit is known.
              onDraftChange={(d) =>
                onSettingDraft({
                  ...d,
                  identity: {
                    deviceId: chosen.device.deviceId,
                    profileId: chosen.profile.profileId,
                    profileVersion: chosen.profile.version,
                    modeKey: mode.key,
                  },
                })
              }
            />
          ) : blockId && recordAndCount && mode && !recordedSetupUnavailable ? (
            <MachineReadingEntry
              // REMOUNTED WHEN THE IDENTITY CHANGES, which is the whole fix.
              //
              // The draft is keyed by group, stage and field - NOT by mode - so
              // when two modes reuse a field identity (the galvanic and adjunct
              // fixtures both declare `current`) a value typed under the old
              // mode stayed in the box and could be submitted under the NEW
              // mode's key without being re-read. Changing the mode changed
              // only `modeKey`; React kept the same component mounted with the
              // same draft. A number the practitioner entered for one mode
              // would have been stored as a reading for another
              // (Codex, ebc69ff6).
              //
              // The key covers device, profile version and mode because all
              // three change what the fields MEAN. Historical captures are
              // untouched - this clears an unsaved draft, never a stored row.
              key={`${chosen.device.deviceId}::${chosen.profile.profileId}::${chosen.profile.version}::${mode.key}`}
              profile={chosen.profile}
              mode={mode}
              blockId={blockId}
              deviceId={chosen.device.deviceId}
              // THE IDENTITIES THE BLOCK ALREADY HAS. The same list rendered
              // below as history, handed to the form for the one thing the
              // history cannot do: tell it which probes exist, so a change is
              // attributed to the one it was made on. `groupsFromRecorded`
              // scopes it to this mount's device, version and mode.
              recordedGroups={recordedSetup}
              // The revision path's half of the freeze: the entry owns that
              // save's state, and the controls that can discard its retry
              // key are out here.
              onRecord={recordAndCount!}
              // The host's own save (`settingDraftFrozen`) holds the same block version this save would send: if both went out, the host save
              // wins, this one is rejected as stale, and the editor closes with the typed readings discarded.
              submissionHeld={selectionPending || submissionBlocked || settingDraftFrozen}
            />
          ) : (
            groups.map((group) => (
            <div key={group.key} className="flex flex-col gap-1.5">
              <SectionLabel size="caption">{group.label}</SectionLabel>
              <ul className="flex flex-col gap-1">
                {group.fields.map((f) => (
                  <li
                    key={`${group.key}:${f.key}`}
                    className="text-sm text-neutral-700 dark:text-neutral-300"
                  >
                    {/*
                      TESTIDS ON THE LABEL AND UNIT, not because a test is
                      fussy, but because the field's advisory notes legitimately
                      contain the field's own name - "Current is documented in
                      microamps..." - so a page-wide getByText("Current") is a
                      3-way strict-mode violation. Targeting the label by
                      identity also makes the assertion mean what it says: the
                      MACHINE'S OWN label and unit are rendered, which prose
                      mentioning the word cannot satisfy.
                    */}
                    <span
                      className="font-medium"
                      data-testid={`field-label-${f.key}`}
                    >
                      {f.label}
                    </span>
                    {f.unit && (
                      <span
                        className="ml-1 text-neutral-500"
                        data-testid={`field-unit-${f.key}`}
                      >
                        ({f.unit})
                      </span>
                    )}
                    <span className="ml-2 text-xs text-neutral-500">
                      {f.decimals === 0
                        ? "whole numbers"
                        : `${f.decimals} decimal place${f.decimals === 1 ? "" : "s"}`}
                      {f.optional ? ", optional" : ""}
                      {f.editable ? "" : ", shown by the machine"}
                    </span>
                    {f.advisory.map((note, i) => (
                      <span
                        key={i}
                        className="mt-0.5 block text-xs text-neutral-500"
                      >
                        {note}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
            ))
          ))}
        </div>
      )}

      {/*
        THE WITHHELD-MODEL CATALOGUE IS GONE FROM THE TREATMENT FORM.

        This rendered every unverified model in the catalogue with its full
        evidence reason - firmware conflicts, unread operating screens,
        403ing manuals - eleven entries deep. On a charting form, during a
        treatment, that is a wall of procurement detail between the
        practitioner and the fields she is trying to fill, and Sam's screenshot
        said so ("this looks weird ... is this all prepopulated").

        The information is not deleted: it is `withheld(catalogue)`, still
        computed from the same contract, and belongs on an owner or support
        machine-readiness surface where someone is actually deciding what to
        register. What charting needs is a concise reason when there is
        nothing to choose and a useful next action, which is the hint on the
        dropdown above and the owner line below (#860 6156583955).
      */}

      {canManageMachines && selectable.length === 0 && scope && (
        <p
          className="text-xs text-neutral-600 dark:text-neutral-400"
          data-testid="machine-owner-hint"
        >
          You own this studio, so you can register its machines.{" "}
          {OWNER_INPUT_REQUEST}
        </p>
      )}

      {/*
        WHAT SHE HAS ALREADY RECORDED TODAY, ABOVE what she did last time, and
        both above the entry fields. The order is the order of the questions
        she actually asks: which machine, what have I already recorded on this
        treatment, what did she have last time, and then what am I entering
        now. Putting today's record below last visit's reference would bury
        the one that stops a double capture.
      */}
      <MachineRecordedSetups
        readings={recordedSetup}
        catalogue={catalogue}
        unitNames={unitNames}
        unavailable={recordedSetupUnavailable}
      />

      <MachinePriorSetup
        readings={priorSetup}
        // AND WHETHER THAT READ FAILED. Without this the component cannot
        // tell "no previous treatment" from "could not find out", and the
        // quieter of the two renders as silence.
        unavailable={priorSetupUnavailable}
        catalogue={catalogue}
        unitNames={unitNames}
      />

      <PersistenceStatus
        hasScope={scope != null}
        persistence={persistence}
        // WHAT THE BLOCK HOLDS, not what this visit did: the saved identity comes from the area's own record, and the readings are
        // the ones recorded for the block (this visit's own saves are the floor until the page refreshes them).
        identitySaved={
          Boolean(blockId) && (savedDeviceId !== null || (initialLegacyChosen && legacyMachine !== null))
        }
        modeSaved={Boolean(blockId) && savedDeviceId !== null && savedModeKey !== null && savedModeKey !== ""}
        // CURRENT settings (the highest revision of each group, absences not counted), never the row count: the list holds every
        // revision. A number is shown ONLY while the list is known current. After a save of this visit the list is the old snapshot
        // until the host's refresh replaces it, and when that refresh failed it stays old; the old count is not even a floor (a later
        // revision can have fewer fields, or absences), so then NO number is shown.
        readingsSaved={recordedSetupUnavailable ? null : recordedSummary(recordedSetup).current}
        earlierVersions={recordedSummary(recordedSetup).earlierVersions}
        absenceOnly={recordedSummary(recordedSetup).absenceOnly}
        readingsExact={
          !recordedSetupUnavailable &&
          !submissionBlocked &&
          !(savedAgainst !== null && savedAgainst.list === recordedSetup)
        }
        savedThisVisit={savedCount > 0}
        rememberedDeviceId={selection.persisted}
      />
    </section>
  );
}

/** The panel reads and reports through the host's draft registry; mounted without a host it brings its own. */
export function MachineFirstSetupPanel(props: MachineFirstSetupPanelProps) {
  const hosted = useHasDraftRegistry();
  return hosted ? (
    <MachineFirstSetupPanelImpl {...props} />
  ) : (
    <LocalDraftRegistry>
      <MachineFirstSetupPanelImpl {...props} />
    </LocalDraftRegistry>
  );
}

/**
 * What is and is not actually saved.
 *
 * Shown in the UI rather than left to a comment, because a demo audience and a
 * practitioner both reasonably assume a panel that lets you choose something
 * remembers it. Neither statement here is a limitation to be fixed before this
 * ships - they are the honest status of the slice, and they disappear when the
 * storage work lands.
 */
function PersistenceStatus({
  hasScope,
  persistence,
  identitySaved,
  modeSaved,
  readingsSaved,
  readingsExact,
  savedThisVisit,
  earlierVersions,
  absenceOnly,
  rememberedDeviceId,
}: {
  hasScope: boolean;
  persistence: PersistenceCapability;
  /** The block has a saved machine (a unit, or the existing workflow). */
  identitySaved: boolean;
  /** ...and that unit has a saved mode. A unit can be saved without one, and the line must not claim it. */
  modeSaved: boolean;
  /** Readings saved for this block, or null when that could not be read. */
  readingsSaved: number | null;
  /** False while the list is known stale (saved this visit, refresh not landed or failed): no number is shown then. */
  readingsExact: boolean;
  /** Some rows are superseded revisions. */
  earlierVersions: boolean;
  /** Rows exist and every current one is an absence. */
  absenceOnly: boolean;
  /** This visit saved readings (so "could not be read" is not "nothing"). */
  savedThisVisit: boolean;
  /**
   * The machine ACTUALLY remembered right now, or null.
   *
   * Separate from `persistence` on purpose. `persistence.persisted` says the
   * store CAN keep a choice; it says nothing about whether one exists. Reading
   * the answer off the capability made this line claim "Remembered: yes" for
   * every authenticated practitioner with a working database - before any
   * machine was chosen, and immediately after the selection was cleared
   * (Codex, a66f5ec9).
   */
  rememberedDeviceId: string | null;
}) {
  return (
    <dl
      className="flex flex-col gap-1 border-t border-neutral-200 pt-3 text-xs text-neutral-500 dark:border-neutral-800"
      data-testid="machine-first-status"
      data-persistence={persistence.kind}
    >
      <div className="flex gap-1.5">
        <dt className="font-medium">Remembered:</dt>
        {persistence.persisted ? (
          <dd>
            {persistence.kind === "test-store"
              ? "test store only. Not a database, and never reported to a practitioner."
              : rememberedDeviceId
                ? "yes, for you in this studio."
                : "nothing yet. The machine you choose will be kept for you in this studio."}
          </dd>
        ) : (
          <dd>
            no. {persistence.reason}{" "}
            {hasScope
              ? ""
              : "This surface does not know which practitioner and studio is charting either."}
          </dd>
        )}
      </div>
      {identitySaved && (
        <div className="flex gap-1.5" data-testid="machine-first-status-identity">
          <dt className="font-medium">Machine:</dt>
          <dd>saved to this block.{modeSaved ? " Mode: saved." : ""}</dd>
        </div>
      )}
      <div className="flex gap-1.5" data-testid="machine-first-status-readings">
        <dt className="font-medium">Readings from this panel:</dt>
        <dd>
          {/*
            Two facts, said separately. "Nothing from this panel" used to cover both, and it was wrong twice: after a machine is chosen
            (the block saves the machine and mode) and on reopen beside the saved list (it counted only this visit's saves).
          */}
          {readingsSaved === null
            ? savedThisVisit
              ? "saved this visit. The count could not be read just now. The treatment fields below are separate and unchanged."
              : "could not be checked just now. The treatment fields below are unchanged and remain the record."
            : !readingsExact
              ? "saved this visit. The count will update when the list refreshes. The treatment fields below are separate and unchanged."
              : readingsSaved > 0
                ? `${readingsSaved} setting${readingsSaved === 1 ? "" : "s"} saved to this block's machine record${earlierVersions ? " (earlier versions kept)" : ""}. The treatment fields below are separate and unchanged.`
                : absenceOnly
                  ? "no values yet. The treatment fields below are unchanged and remain the record."
                  : "none yet. The treatment fields below are unchanged and remain the record."}
        </dd>
      </div>
    </dl>
  );
}

function ProfileProvenanceNote({ profile }: { profile: MachineProfile }) {
  const p = profileProvenance(profile);
  return (
    <div
      className="flex flex-col gap-0.5 text-xs text-neutral-600 dark:text-neutral-400"
      data-testid="profile-provenance"
    >
      <p>
        {p.title} · {p.versionLabel} ·{" "}
        <span data-testid="profile-confirmation" data-state={p.confirmation}>
          {p.confirmationLabel}
        </span>
      </p>
      {p.sources.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
