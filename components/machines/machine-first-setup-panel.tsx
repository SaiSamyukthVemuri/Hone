"use client";

import { machineModelLabel, machineUnitLabel, shownUnitName } from "@/lib/machines/display-name";
import { recordedSummary } from "@/lib/machines/recorded-count";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Preselect } from "@/lib/machines/preselect";
import { pickerUnits } from "@/lib/machines/picker-entries";
import { LEGACY_MACHINE_OPTION_VALUE } from "@/lib/machines/legacy-machine";
import { machinePickerHint, singleMachineText } from "@/lib/machines/enabled-machines";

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
import { useKeptReadings } from "./kept-readings";
import { keptReadingsFit, recordedCaptures, type KeptReadings, type ReadingsTarget } from "@/lib/machines/kept-readings";
import { MachinePriorSetup } from "./machine-prior-setup";
import { MachineRecordedSetups } from "./machine-recorded-setups";
import {
  MachineSettingDraft,
  type ParkedSettingDraft,
  MachineSettingDraftReset,
} from "./machine-setting-draft";
import { copyCurrentSettingGroups, groupsFromRecorded, type GroupSubmission } from "@/lib/machines/setting-groups";
import type { PendingSetupIdentity, ReusedMachineSetup } from "@/lib/machines/pending-setup";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import { profileById } from "@/lib/machines/catalogue";
import { nativeFieldGroups } from "@/lib/machines/charting";
import { NO_MACHINE_REGISTERED, OWNER_INPUT_REQUEST } from "@/lib/machines/owner-input-copy";
import { useChartingView } from "@/components/charting-view-context";
import { MachineHelp } from "./machine-help";
import {
  selectableDevices,
  supportedModes,
  type SelectionScope,
  type StudioDevice,
} from "@/lib/machines/selection";

export type MachineFirstSetupPanelProps = {
  devices?: readonly StudioDevice[];
  scope?: SelectionScope | null;
  initialDeviceId?: string | null;
  initialModeKey?: string | null;
  unavailableSelection?: { deviceId: string; reason: string } | null;
  suggestedMachine?: { deviceId: string; displayName: string } | null;
  restoredSelection?: { deviceId: string; modeKey: string } | null;
  unitNames?: Readonly<Record<string, string>>;
  catalogue?: readonly MachineProfile[];
  persistence?: PersistenceCapability;
  inventoryReason?: string | null;
  rolloutNotice?: string | null;
  onChosenModel?: (model: string | null) => void;
  onlyChoice?: Preselect;
  blockId?: string | null;
  settingDraftFrozen?: boolean;
  onSettingDraft?: (
    draft: {
      groups: GroupSubmission[];
      blocking: string | null;
      identity: PendingSetupIdentity;
    } | null,
  ) => void;
  canManageMachines?: boolean;
  priorSetup?: RecordedReading[];
  recordedSetup?: RecordedReading[];
  priorSetupUnavailable?: boolean;
  recordedSetupUnavailable?: boolean;
  submissionBlocked?: boolean;
  onSelectMachine?: (choice: {
    deviceId: string | null;
    modeKey: string | null;
    legacy?: boolean;
  }) => Promise<{
    ok: boolean;
    error?: string;
    reverted?: boolean;
    fallback?: { deviceId: string | null; modeKey: string | null; legacy: boolean };
  }>;
  legacyMachine?: { profileId: string; label: string } | null;
  reuse?: ReusedMachineSetup | null;
  singleMachineAsText?: boolean;
  multiplexRoute?: { deviceId: string; modeKey: string; unspecified?: boolean } | null;
  applyRequestOnMount?: boolean;
  readingsHost?: HTMLDivElement | null;
  modeHost?: HTMLDivElement | null;
  multiplexRequest?: { seq: number; want: boolean } | null;
  onMultiplexOutcome?: (seq: number, outcome: "applied" | "not_applied") => void;
  initialLegacyChosen?: boolean;
  nativeLocked?: boolean;
  hideNativeLockedNote?: boolean;
  convertOffered?: boolean;
  parkStore?: { current: Map<string, ParkedSettingDraft> };
  savedDeviceId?: string | null;
  savedModeKey?: string | null;
  onKindChange?: (kind: "none" | "legacy" | "native") => void;
  onResolvedChoice?: (
    choice:
      | { deviceId: string; modeKey: string; legacy?: false }
      | { deviceId: null; modeKey: null; legacy: true }
      | null,
  ) => void;
  onRecord?: (input: {
    blockId: string;
    machineId: string;
    modeKey: string;
    idempotencyKey: string;
    groups: Array<{
      groupKey: string | null;
      newGroupRef: string | null;
      channels: number[];
      readings: ReadingSubmission[];
    }>;
    expectedGroupKeys?: string[];
  }) => Promise<{
    ok: boolean;
    error?: string;
    captures?: number;
    written?: number;
    reused?: boolean;
  }>;
};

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
  reuse = null,
  singleMachineAsText = false,
  multiplexRoute = null,
  applyRequestOnMount = false,
  readingsHost,
  modeHost,
  multiplexRequest = null,
  onMultiplexOutcome,
  initialLegacyChosen = false,
  nativeLocked = false,
  hideNativeLockedNote = false,
  convertOffered = false,
  parkStore,
  savedDeviceId = null,
  savedModeKey = null,
  onKindChange,
  onResolvedChoice,
  onRecord,
}: MachineFirstSetupPanelProps) {
  const selectionRequestRef = useRef(0);
  const [selectionPending, setSelectionPending] = useState(false);
  const { anyUnresolved: revisionUnresolved } = useDraftView();
  const identityFrozen = settingDraftFrozen || revisionUnresolved;
  const selectable = scope ? selectableDevices(scope, devices, catalogue) : [];
  const isNewView = useChartingView() === "new";
  const routeUnit = (() => {
    if (!scope || !multiplexRoute?.unspecified) return null;
    const d = devices.find((x) => x.deviceId === multiplexRoute.deviceId && x.isUnspecified === true && x.studioId === scope.studioId);
    const profile = d ? profileById(d.profileId, catalogue) : null;
    return d && profile && profile.availability === "active" && d.profileVersion === profile.version ? { device: d, profile } : null;
  })();
  const choosable = routeUnit ? [...selectable, routeUnit] : selectable;
  const source = reuse?.identity;
  const reusedDevice = choosable.find(({ device }) =>
    source && device.deviceId === source.deviceId && (source.profileId === null || source.profileId === device.profileId),
  );
  const reusedLegacy = source?.deviceId === null && source.profileId !== null && source.profileId === legacyMachine?.profileId;
  const [selection, setSelection] = useState<SelectionState>(() =>
    reuse ? (reusedDevice ? restoredSelection(reusedDevice.device.deviceId, null) : initialSelection(null))
    : restored
      ? restoredSelection(
          restored.deviceId,
          unavailableSelection?.deviceId ?? initialDeviceId,
        )
      :
    unavailableSelection
      ? unusableSelection(unavailableSelection.deviceId, unavailableSelection.reason)
      : initialDeviceId == null && onlyChoice?.kind === "native"
        ? restoredSelection(onlyChoice.deviceId, null)
        : initialSelection(initialDeviceId),
  );
  const deviceId = selection.selected;
  const selectionNote = selection.note;
  const [modeKey, setModeKey] = useState<string | null>(
    reuse ? (reusedDevice ? source?.modeKey ?? "" : null) : restored ? restored.modeKey : initialModeKey,
  );
  const [savedCount, setSavedCount] = useState(0);
  const [savedAgainst, setSavedAgainst] = useState<{ list: typeof recordedSetup } | null>(null);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const [legacyChosen, setLegacyChosen] = useState(
    reuse ? reusedLegacy : (initialLegacyChosen || (onlyChoice?.kind === "legacy" && !restored && !unavailableSelection && initialDeviceId == null)) && legacyMachine !== null,
  );
  const xcellRouted = multiplexRoute !== null && (legacyMachine !== null || multiplexRoute.unspecified === true);
  const chooseDevice = async (next: string | null, legacy = false) => {
    const writeFirst = Boolean(blockId && onSelectMachine);
    const before = { deviceId, legacy: legacyChosen, modeKey };
    const nextPick =
      next === null ? undefined : choosable.find((s) => s.device.deviceId === next);
    const nextMode = nextPick
      ? (supportedModes(nextPick.device, nextPick.profile)[0]?.key ?? null)
      : null;
    if (!writeFirst) {
      setLegacyChosen(legacy);
      setModeKey(nextMode);
      setSelection((prev) => selectionRequested(prev, next));
    }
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

  const chooseMode = async (key: string) => {
    const writeFirst = Boolean(blockId && onSelectMachine);
    if (!writeFirst) {
      setModeKey(key);
      setSelection((prev) => selectionRequested(prev, deviceId));
    }
    const token = ++selectionRequestRef.current;
    setSelectionPending(true);
    let write: Awaited<ReturnType<NonNullable<typeof onSelectMachine>>> | null = null;
    try {
      write = onSelectMachine
        ? await onSelectMachine({ deviceId, modeKey: key })
        : null;
    } catch {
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

  const chosen = legacyChosen
    ? null
    : (choosable.find((s) => s.device.deviceId === deviceId) ?? null);
  const chosenModel = legacyChosen
    ? (legacyMachine?.label ?? null)
    : chosen
      ? machineModelLabel(chosen.profile)
      : Boolean(blockId) && savedDeviceId !== null
        ? `${unitNames[savedDeviceId] ?? "Saved machine"} (no longer available)`
        : null;
  const chosenUnitName = chosen ? shownUnitName(chosen.device.displayName, chosen.profile.profileId) : null;
  useEffect(() => {
    onChosenModel?.(chosenModel);
  }, [onChosenModel, chosenModel]);
  const modes = chosen ? supportedModes(chosen.device, chosen.profile) : [];
  const modeKeySet = modeKey !== null && modeKey !== undefined;
  const modeFound = modeKeySet ? (modes.find((m) => m.key === modeKey) ?? null) : null;
  const modeUnresolved = Boolean(chosen) && modeKeySet && (modes.length > 0 || reuse !== null) && modeFound === null;
  const mode = modeUnresolved ? null : (modeFound ?? modes[0] ?? null);
  const groups = chosen && mode ? nativeFieldGroups(chosen.profile, mode) : [];
  const unsupported = chosen ? unsupportedModes(chosen.profile) : [];
  const savedUnavailable = Boolean(blockId) && savedDeviceId !== null && !legacyChosen && chosen === null;
  const machineKind: "none" | "legacy" | "native" = legacyChosen
    ? "legacy"
    : (chosen && mode) || savedUnavailable || modeUnresolved
      ? "native"
      : "none";
  const ownParkedNative = useRef(new Map<string, ParkedSettingDraft>());
  const parkedNative = parkStore ?? ownParkedNative;
  const blockIdAtMount = useRef(blockId);
  useEffect(() => {
    if (blockId && !blockIdAtMount.current) parkedNative.current.clear();
  }, [blockId]);
  const handledMultiplexSeq = useRef(applyRequestOnMount ? 0 : (multiplexRequest?.seq ?? 0));
  useEffect(() => {
    if (!multiplexRequest || multiplexRequest.seq === handledMultiplexSeq.current) return;
    if (!xcellRouted || !multiplexRoute || blockId) {
      handledMultiplexSeq.current = multiplexRequest.seq;
      if (multiplexRequest.want) onMultiplexOutcome?.(multiplexRequest.seq, "not_applied");
      return;
    }
    if (identityFrozen) {
      handledMultiplexSeq.current = multiplexRequest.seq;
      if (multiplexRequest.want) onMultiplexOutcome?.(multiplexRequest.seq, "not_applied");
      return;
    }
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
  const reusedMachineUnavailable = Boolean(source && !reusedDevice && !reusedLegacy && !chosen && !legacyChosen);
  useEffect(() => {
    onResolvedChoice?.(
      legacyChosen
        ? { deviceId: null, modeKey: null, legacy: true }
        : resolvedDeviceId && resolvedModeKey
          ? { deviceId: resolvedDeviceId, modeKey: resolvedModeKey }
          : null,
    );
  }, [legacyChosen, resolvedDeviceId, resolvedModeKey, onResolvedChoice]);

  const recordAndCount: typeof onRecord = onRecord
    ? async (input) => {
        const out = await onRecord(input);
        if (out.ok) {
          const written =
            out.written ??
            input.groups.reduce((n, g) => n + g.readings.length, 0);
          setSavedCount((n) => n + written);
          setSavedAgainst({ list: recordedSetup });
        }
        return out;
      }
    : undefined;

  const routeAsLegacy = !reuse && xcellRouted && legacyMachine !== null && deviceId === multiplexRoute?.deviceId;
  const selectValue = legacyChosen || routeAsLegacy
                ? LEGACY_MACHINE_OPTION_VALUE
                : (deviceId ?? (savedUnavailable ? savedDeviceId : "") ?? "");
  const selectableInPicker = reuse && routeUnit?.device.deviceId === deviceId ? choosable : selectable;
  const pickerDevices = pickerUnits(selectableInPicker, { legacyOffered: legacyMachine !== null, xcellRouted: xcellRouted && !reuse, currentDeviceId: deviceId });
  const unitOptions = pickerDevices.map(({ device, profile }) => ({ value: device.deviceId, label: machineUnitLabel(device, profile) }));
  const legacyOption = legacyMachine && !(reuse && unitOptions.some((o) => o.label === legacyMachine.label))
    ? { value: LEGACY_MACHINE_OPTION_VALUE, label: legacyMachine.label }
    : null;
  const pickerOptions = scope ? [...unitOptions, ...(legacyOption ? [legacyOption] : [])] : [];
  const readFailed = inventoryReason !== null && inventoryReason !== NO_MACHINE_REGISTERED;
  const helpInstead = isNewView && scope !== null && selectable.length === 0 && !chosen;
  const singleText = singleMachineText({ switchesOn: singleMachineAsText, creating: !blockId, options: pickerOptions, value: selectValue });
  const [putBackCount, setPutBackCount] = useState(0);
  const placeReadings = (content: ReactNode) => {
    const editor = <Fragment key={putBackCount}>{content}</Fragment>;
    return readingsHost && chosen && mode ? createPortal(editor, readingsHost) : editor;
  };
  const placeModes = (picker: ReactNode) => (modeHost && chosen ? createPortal(picker, modeHost) : picker);

  const settingIdentity = chosen && mode ? {
    deviceId: chosen.device.deviceId,
    profileId: chosen.profile.profileId,
    profileVersion: chosen.profile.version,
    modeKey: mode.key,
  } : null;
  const settingKey = settingIdentity && `${settingIdentity.deviceId}::${settingIdentity.profileId}::${settingIdentity.profileVersion}::${settingIdentity.modeKey}`;
  const readingsTarget: ReadingsTarget | null = chosen && mode && settingIdentity ? {
    identity: settingIdentity,
    unit: routeAsLegacy ? (legacyMachine?.label ?? chosen.device.displayName) : chosen.device.displayName,
    mode: mode.nativeLabel,
    captures: blockId ? recordedCaptures(recordedSetup) : [],
    recordedGroupKeys: blockId ? groupsFromRecorded(recordedSetup, settingIdentity).filter((g) => g.recorded).map((g) => g.id) : [],
    profile: chosen.profile,
    fieldGroups: groups,
  } : null;
  const keptReadings = useKeptReadings();
  const putBackEntry = useRef<KeptReadings | null>(null);
  const readingsOpen = blockId ? Boolean(onRecord) && !recordedSetupUnavailable && !submissionBlocked : Boolean(onSettingDraft);
  const fitFor = (kept: KeptReadings) => keptReadingsFit(kept, readingsOpen && !selectionPending && !identityFrozen ? readingsTarget : null);
  const fit = keptReadings?.offer ? fitFor(keptReadings.offer) : "choose";
  const onFit = keptReadings?.onFit;
  useEffect(() => {
    onFit?.(fit);
    return () => onFit?.("choose");
  }, [onFit, fit]);
  useEffect(() => {
    if (!keptReadings) return;
    const { putBack } = keptReadings;
    putBack.current = (kept) => {
      if (!settingKey || fitFor(kept) !== "fits") return false;
      if (blockId) putBackEntry.current = kept;
      // Constraint: out-of-range confirmations are not kept, so each value is confirmed again before a save.
      else parkedNative.current.set(settingKey, { groups: kept.groups, groupOrdinal: kept.groupOrdinal, confirmed: [], edited: true });
      setPutBackCount((n) => n + 1);
      return true;
    };
    return () => { putBack.current = null; };
  });
  useEffect(() => {
    putBackEntry.current = null;
  }, [putBackCount]);
  const restoredDraft = settingKey ? parkedNative.current.get(settingKey) : undefined;
  const onSourceMode = settingIdentity && source?.deviceId === settingIdentity.deviceId && source.modeKey === settingIdentity.modeKey;
  const copiedGroups = !restoredDraft && !blockId && reuse && settingIdentity && onSourceMode
    ? copyCurrentSettingGroups(reuse.readings, settingIdentity, groups)
    : [];
  const sourceHasReadings = source && reuse?.readings.some((reading) =>
    reading.deviceId === source.deviceId && reading.modeKey === source.modeKey && reading.value.kind !== "absent",
  );
  const settingsNeedEntry = (legacyChosen && Boolean(source?.deviceId)) || (
    Boolean(source && settingIdentity) && !restoredDraft && copiedGroups.length === 0 && (!onSourceMode || sourceHasReadings)
  );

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
      </div>

      {scope && (
        <FieldLabel
          label="Machine"
          hint={helpInstead && !readFailed ? undefined : machinePickerHint({ selectableCount: selectable.length, chosen: chosen !== null, singleText, inventoryReason, legacyOffered: legacyMachine !== null })}
        >
          {singleText !== null ? (
            <p className="py-2 text-sm font-medium" data-testid="machine-single">{singleText}</p>
          ) : (
          <select
            className={fieldControlClass()}
            ref={selectRef}
            value={selectValue}
            onChange={(e) =>
              e.target.value === LEGACY_MACHINE_OPTION_VALUE
                ? void chooseDevice(null, true)
                : void chooseDevice(e.target.value || null)
            }
            disabled={
              (pickerDevices.length === 0 && !legacyMachine) ||
              selectionPending ||
              identityFrozen
            }
            data-testid="machine-select"
          >
            <option value="">Choose machine…</option>
            {unitOptions.map((o) => <option key={o.value} value={o.value} disabled={nativeLocked}>{o.label}</option>)}
            {savedUnavailable && savedDeviceId !== null && (
              <option value={savedDeviceId} disabled>
                {(unitNames[savedDeviceId] ?? "Saved machine") + " (saved on this area, no longer available)"}
              </option>
            )}
            {legacyOption && <option value={legacyOption.value}>{legacyOption.label}</option>}
          </select>
          )}
        </FieldLabel>
      )}
      {scope && rolloutNotice && selectable.length > 0 && (
        <p className="text-sm text-amber-800 dark:text-amber-300" role="status" data-testid="machine-rollout-unavailable">
          {rolloutNotice}
        </p>
      )}
      {reusedMachineUnavailable && (
        <p className="text-sm text-amber-800 dark:text-amber-300" role="status" data-testid="reused-machine-unavailable">
          {reuse?.unitName ?? "The source machine"} is unavailable for another area. Choose the machine you are using.
        </p>
      )}
      {settingsNeedEntry && (
        <p className="text-sm text-amber-800 dark:text-amber-300" role="status">
          The source settings could not be applied to this machine and mode. Enter the settings shown on the machine.
        </p>
      )}
      {modeUnresolved && (
        <p className="text-sm text-amber-800 dark:text-amber-300" role="status" data-testid="machine-mode-unresolved">
          {reuse ? "The source mode is unavailable or missing. Choose a mode to continue." : modeKey === ""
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
          {convertOffered ? "This area already has readings. To chart MultiPlex here, choose Thermolysis, then MultiPlex under Modality. Add a new area to chart another machine." : xcellRouted ? "This area already has readings saved in the other modes of this machine. Add a new area to chart MultiPlex." : "This area already has Apilus xCell Pur readings. Add a new area to chart another machine."}
        </p>
      )}

      {scope &&
        suggestedMachine &&
        !deviceId &&
        !unavailableSelection &&
        selectable.some((s) => s.device.deviceId === suggestedMachine.deviceId) && (
          <div
            className="flex flex-wrap items-center gap-2 text-sm"
            data-testid="machine-suggestion"
          >
            <span>Last used for this client: {suggestedUnitLabel(suggestedMachine, selectable)}</span>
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

      {selectionNote && (
        <p
          className="text-xs text-amber-700 dark:text-amber-500"
          role="status"
          data-testid="machine-selection-not-remembered"
        >
          {selectionNote}
        </p>
      )}
      {!blockId && onSettingDraft && !(chosen && mode) && (
        <MachineSettingDraftReset onSettingDraft={onSettingDraft} />
      )}
      {legacyChosen && (
        <p
          data-field-help=""
          className="text-sm text-neutral-600 dark:text-neutral-400"
          data-testid="machine-legacy-chosen"
        >
          {legacyMachine?.label}: use the treatment fields below.
        </p>
      )}
      {helpInstead ? (
        legacyChosen || readFailed ? null : <MachineHelp canManageMachines={canManageMachines} />
      ) : selectable.length === 0 && !chosen && !legacyMachine ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400" hidden={legacyChosen}>
          No verified machine is available to select yet.{" "}
          {!scope
            ? "This surface does not yet know which practitioner and studio is charting, so no machine list can be scoped to it."
            : (inventoryReason ??
              "This studio has no registered machine on a reviewed profile.")}
        </p>
      ) : !chosen ? (
        isNewView ? null : <p className="text-sm text-neutral-600 dark:text-neutral-400" hidden={legacyChosen}>
          Choose the machine you are working on, and its own settings appear
          here.
        </p>
      ) : (
        <div className="flex flex-col gap-3" data-testid="machine-chosen">
          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
            {routeAsLegacy ? legacyMachine?.label : chosenUnitName}
            <span className="ml-2 font-normal text-neutral-600 dark:text-neutral-400">
              {chosenModel !== chosenUnitName &&
                !routeAsLegacy
                ? chosenModel
                : ""}
              {mode ? ` · ${mode.nativeLabel}` : ""}
            </span>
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

          {placeModes(
            <>
              {(modes.length > 1 || modeUnresolved) && (
                <div className="flex flex-col gap-1.5" data-testid="machine-mode-picker">
                  <SectionLabel size="caption">Mode</SectionLabel>
                  <div className="flex flex-wrap gap-2">
                    {modes.map((m) => (
                      <Button
                        key={m.key}
                        type="button"
                        variant={m.key === mode?.key ? "primary" : "secondary"}
                        size="sm"
                        onClick={() => void chooseMode(m.key)}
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

              {unsupported.length > 0 && (
                <div className="flex flex-col gap-1" data-testid="machine-unsupported-modes">
                  <SectionLabel size="caption">Not supported yet</SectionLabel>
                  <ul className="flex flex-col gap-1 text-sm text-neutral-600 dark:text-neutral-400">
                    {unsupported.map((u) => (
                      <li key={u.key} data-testid={`machine-unsupported-${u.key}`}>
                        <span className="font-medium text-neutral-800 dark:text-neutral-200">{u.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>,
          )}

          {placeReadings(!blockId && onSettingDraft && mode && settingIdentity && settingKey ? (
            <MachineSettingDraft
              frozen={settingDraftFrozen}
              key={settingKey}
              target={readingsTarget}
              profile={chosen.profile}
              mode={mode}
              restore={restoredDraft ?? (copiedGroups.length > 0 ? { groups: copiedGroups, groupOrdinal: copiedGroups.length, confirmed: [] } : null)}
              onPark={(p) => parkedNative.current.set(settingKey, p)}
              onDraftChange={(d) => onSettingDraft({ ...d, identity: settingIdentity })}
            />
          ) : blockId && recordAndCount && mode && !recordedSetupUnavailable ? (
            <MachineReadingEntry
              key={`${chosen.device.deviceId}::${chosen.profile.profileId}::${chosen.profile.version}::${mode.key}`}
              target={readingsTarget}
              restore={putBackEntry.current}
              profile={chosen.profile}
              mode={mode}
              blockId={blockId}
              deviceId={chosen.device.deviceId}
              recordedGroups={recordedSetup}
              onRecord={recordAndCount!}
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

      {!isNewView && canManageMachines && selectable.length === 0 && !legacyMachine && scope && (
        <p
          className="text-xs text-neutral-600 dark:text-neutral-400"
          data-testid="machine-owner-hint"
        >
          You own this studio, so you can register its machines.{" "}
          {OWNER_INPUT_REQUEST}
        </p>
      )}

      <MachineRecordedSetups
        readings={recordedSetup}
        catalogue={catalogue}
        unitNames={unitNames}
        unavailable={recordedSetupUnavailable}
      />

      <MachinePriorSetup
        readings={priorSetup}
        unavailable={priorSetupUnavailable}
        catalogue={catalogue}
        unitNames={unitNames}
      />

      <PersistenceStatus
        hasScope={scope != null}
        persistence={persistence}
        identitySaved={
          Boolean(blockId) && (savedDeviceId !== null || (initialLegacyChosen && legacyMachine !== null))
        }
        modeSaved={Boolean(blockId) && savedDeviceId !== null && savedModeKey !== null && savedModeKey !== ""}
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
  identitySaved: boolean;
  modeSaved: boolean;
  readingsSaved: number | null;
  readingsExact: boolean;
  earlierVersions: boolean;
  absenceOnly: boolean;
  savedThisVisit: boolean;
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

function suggestedUnitLabel(
  suggested: { deviceId: string; displayName: string },
  selectable: ReadonlyArray<{ device: { deviceId: string; displayName: string }; profile: Parameters<typeof machineUnitLabel>[1] }>,
): string {
  const live = selectable.find((s) => s.device.deviceId === suggested.deviceId);
  return live ? machineUnitLabel(live.device, live.profile) : suggested.displayName;
}
