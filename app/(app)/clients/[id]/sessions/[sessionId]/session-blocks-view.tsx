"use client";

import { useChartRailRequest } from "./chart-rail";
import { useChartingView } from "@/components/charting-view-context";
import { disabledInSettings } from "@/lib/machines/enabled-machines";
import type { StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import type { PreviousVisitProbe } from "@/lib/sessions/previous-visit-probe";
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { FAST_CHART_PARAM } from "@/lib/sessions/fast-chart-start";
import type { ProbeLotSuggestions } from "@/lib/record-keeping/probe-lot-suggestion";
import type { ProbeLotOption } from "@/lib/record-keeping/probe-lot-inventory";
import type { ElectrolysisEntry } from "@/lib/types/database";
import { resolveBlockAreas } from "@/lib/sessions/block-areas";
import { blockAreaTitle } from "@/lib/sessions/area-title";
import { recordedForReuse, reuseSources, type NativeReadings, type RecordedForReuse, type ReuseSource } from "@/lib/sessions/reuse-settings";
import { useOpenForKeptDraft } from "@/lib/sessions/use-block-draft";
import type {
  SessionBlockWithEntries,
  TreatmentParams,
} from "@/lib/supabase/queries";
import { ELECTROLYSIS_MODES, apilusModalityLabel } from "@/lib/constants";
import {
  isReactionType,
  numbingDisplay,
  reactionTypeLabel,
  toleranceLabel,
} from "@/lib/sessions/clinical-response";
import { reactionLabelsFromChips } from "@/lib/sessions/reaction-unified";
import { ElectrolysisEntryRow } from "@/components/entry-row";
import { MachineRecordedSetups } from "@/components/machines/machine-recorded-setups";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { isNativeMachineBlock } from "@/lib/machines/legacy-machine";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { BlockSetupForm, savedAreaOf, type OpenForm, type OpenForms } from "./block-setup-form";
import { CopyPreviousAreasPanel } from "./CopyPreviousAreasPanel";
import { Movable } from "./movable";
import { SavedPassFinding } from "./saved-pass-finding";
import { RecordedCard, RecordedHeading } from "./recorded-card";
import type { LastVisitOffer, ReuseOffer } from "./reuse-actions";
import { MultiplexPendingBanner } from "./MultiplexPendingBanner";
import { finishCarriedSplit, legacyPassCount, legacyReadingGroups } from "@/lib/machines/multiplex-convert";
import { pendingMultiplexConversions, type ConvertClaim } from "@/lib/machines/multiplex-convert";
import { XCELL_MULTIPLEX_MODE_KEY } from "@/lib/machines/xcell-route";
import { EARLIER_READINGS_TITLE, EARLIER_READINGS_UNAVAILABLE, earlierReadingGroups, type EarlierReadings } from "@/lib/machines/multiplex-earlier-readings";
import { SimplifiedEntryForm } from "./simplified-entry-form";
import { RemovePassButton } from "@/components/remove-pass-button";
import { RemoveAreaButton } from "@/components/remove-area-button";
import { deleteElectrolysisEntryAction } from "./actions";
import { removeSessionAreaAction } from "./block-actions";
import { SectionLabel } from "@/components/ui/section-label";
import { SessionTreatmentTime } from "@/components/session-treatment-time";

export type LastVisitRecord = { sessionId: string; startedAt: string; recorded: RecordedForReuse[] };

type Props = {
  priorProbe?: PreviousVisitProbe | null;
  lastVisit?: LastVisitRecord | "unavailable" | null;
  canCopyLastVisit?: boolean | "unavailable";
  chartFinished?: boolean;
  sessionId: string;
  clientId: string;
  blocks: SessionBlockWithEntries[];
  nativeReadings?: Record<string, { readings: RecordedReading[]; unavailable: boolean }>;
  nativeUnitNames?: Record<string, string>;
  orphanEntries: ElectrolysisEntry[];
  clientTagLabels?: ReadonlyArray<string>;
  defaultPrimaryArea?: string | null;
  defaultMachineFrequency?: string | null;
  multiplexOffer?: { deviceId: string } | null;
  convertClaims?: ReadonlyArray<ConvertClaim>;
  convertClaimsOk?: boolean;
  convertCheckFailed?: boolean;
  earlierReadings?: { ok: boolean; byNewId: Record<string, EarlierReadings> };
  openMachineForNewArea?: boolean;
  soleMachine?: string | null;
  machineSwitches?: StudioMachineSettings | null;
  probeLotSuggestions?: ProbeLotSuggestions;
  probeLotInventory?: ProbeLotOption[];
  autoEditBlockId?: string | null;
  startAdding?: boolean;
  draftScope?: string | null;
};

export function SessionBlocksView({
  sessionId,
  clientId,
  blocks,
  nativeReadings = {},
  nativeUnitNames = {},
  orphanEntries,
  clientTagLabels = [],
  defaultPrimaryArea = null,
  defaultMachineFrequency = null,
  multiplexOffer = null,
  convertClaims = [],
  convertClaimsOk = false,
  convertCheckFailed = false,
  earlierReadings = { ok: true, byNewId: {} },
  openMachineForNewArea = false,
  soleMachine = null,
  machineSwitches = null,
  priorProbe,
  lastVisit = null,
  canCopyLastVisit = false,
  chartFinished = false,
  probeLotSuggestions = { byKey: {}, byLabel: {} },
  probeLotInventory = [],
  autoEditBlockId = null,
  startAdding = false,
  draftScope = null,
}: Props) {
  const view = useChartingView();
  const opensReady = blocks.length === 0 || (!chartFinished && !autoEditBlockId);
  const [adding, setAdding] = useState(() => startAdding || (view === "new" && opensReady));
  const [seenView, setSeenView] = useState(view);
  if (seenView !== view) {
    setSeenView(view);
    if (view === "new" && opensReady) setAdding(true);
  }
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [slotted, setSlotted] = useState<{ id: string; name: string } | null>(null);
  const [reuseSource, setReuseSource] = useState<ReuseSource | null>(null);
  const [bringing, setBringing] = useState(false);
  const lastRead = useRef<ReuseSource[] | null>(null);
  const railRequest = useChartRailRequest();
  const [seenRail, setSeenRail] = useState(railRequest?.n ?? 0);
  const [reuseFrom, setReuseFrom] = useState<SessionBlockWithEntries | null>(null);
  const [reselectFrom, setReselectFrom] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [openedAfterSave, setOpenedAfterSave] = useState(false);
  const [planAreaUsed, setPlanAreaUsed] = useState(false);
  // Constraint: in the New view one form is open for typing. An open form with changes stays, and says so.
  const openForms = useRef(new Set<OpenForm>());
  const closeOthers = useCallback(() => view !== "new" || [...openForms.current].every((form) => form.close()), [view]);
  const keptOpened = useRef(Boolean(autoEditBlockId));
  const openKept = (open: () => void) => {
    if (view === "new") {
      if (keptOpened.current || !closeOthers()) return;
      keptOpened.current = true;
    }
    open();
  };
  useOpenForKeptDraft(
    draftScope ? { scope: draftScope, clientId, sessionId, blockId: null } : null,
    blocks.map((b) => savedAreaOf(b, nativeReadings)),
    () => { if (!adding) openKept(() => setAdding(true)); },
  );
  const reuseFromCard = (source: ReuseSource) => {
    if ([...openForms.current].some((form) => form.take(source)) || !closeOthers()) return;
    setReuseFrom(null);
    setReselectFrom(false);
    setReuseSource(source);
    setFormKey((k) => k + 1);
    setAdding(true);
  };
  useEffect(() => {
    if (!railRequest || railRequest.n === seenRail) return;
    setSeenRail(railRequest.n);
    if (adding || !closeOthers()) return;
    setReuseFrom(railRequest.kind === "reselect" ? blocks.find((b) => b.id === railRequest.blockId) ?? null : null);
    setReselectFrom(railRequest.kind === "reselect");
    setReuseSource(null);
    setFormKey((k) => k + 1);
    setAdding(true);
  }, [railRequest, seenRail, adding, blocks, closeOthers]);
  const [wasAdding, setWasAdding] = useState(adding);
  if (wasAdding !== adding) {
    setWasAdding(adding);
    if (!adding) {
      setReuseFrom(null);
      setReselectFrom(false);
      setReuseSource(null);
      setBringing(false);
      setOpenedAfterSave(false);
    }
  }
  useEffect(() => {
    if (seenRail === 0) return;
    document.getElementById("new-settings-block")?.scrollIntoView({ block: "start" });
  }, [seenRail]);
  const openForm = slotted ? `saved-${slotted.id}` : adding ? `new-${formKey}` : null;
  const shown = useRef({ form: openForm, view });
  useEffect(() => {
    const form = openForm;
    const before = shown.current;
    shown.current = { form, view };
    if (form === null || form === before.form || view !== "new" || before.view !== view) return;
    const start = document.getElementById("new-settings-block");
    start?.scrollIntoView({ block: "start" });
    start?.focus({ preventScroll: true });
  }, [openForm, view]);
  const countAtOpen = useRef<number | null>(null);
  useEffect(() => {
    if (adding) {
      countAtOpen.current ??= blocks.length;
      return;
    }
    if (countAtOpen.current === null || blocks.length <= countAtOpen.current || view !== "new" || autoEditBlockId) return;
    countAtOpen.current = null;
    document.getElementById(`area-${blocks[blocks.length - 1].id}`)?.scrollIntoView({ block: "nearest" });
  }, [adding, blocks, view, autoEditBlockId]);
  const previousBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null;
  const reuseDeviceId = reuseFrom?.studio_machine_id ?? null;
  const reuseReadings = reuseFrom && reuseDeviceId ? nativeReadings[reuseFrom.id] : null;
  const pendingConversions = pendingMultiplexConversions(blocks, convertClaims, convertClaimsOk);
  const stillPending = new Set(pendingConversions.values());
  const switchedTarget = (id: string) => convertClaimsOk && convertClaims.some((c) => c.newId === id) && !stillPending.has(id);
  const sources = useMemo(() => reuseSources(recordedForReuse(blocks), nativeReadings, nativeUnitNames), [blocks, nativeReadings, nativeUnitNames]);
  const last = useMemo((): LastVisitOffer => {
    if (lastVisit === "unavailable") return { startedAt: null, sources: [], load: null, none: "The last visit could not be loaded. Reload to try again.", bringAll: null };
    if (!lastVisit) return { startedAt: null, sources: [], load: null, none: "There is no earlier visit to copy.", bringAll: null };
    const { recorded, sessionId: lastSessionId } = lastVisit;
    const known = reuseSources(recorded, {}, {});
    const machineBlocks = recorded.filter(({ block }) => block.studio_machine_id);
    return {
      startedAt: lastVisit.startedAt,
      sources: known,
      none: known.length === 0 ? "The last visit has no settings to copy." : null,
      bringAll: null,
      load: machineBlocks.length === 0 ? null : async () => {
        if (lastRead.current) return lastRead.current;
        const { readingsForBlockAction } = await import("./machine-setup-actions");
        const read: Record<string, NativeReadings[string]> = {};
        const names: Record<string, string> = {};
        await Promise.all(machineBlocks.map(async ({ block }) => {
          const got = await readingsForBlockAction({ blockId: block.id, clientId, sessionId: lastSessionId }).catch(() => ({ ok: false as const }));
          read[block.id] = got.ok ? { readings: got.readings, unavailable: got.readings.length === 0 } : { readings: [], unavailable: true };
          if (got.ok) Object.assign(names, got.unitNames);
        }));
        const loaded = reuseSources(recorded, read, names);
        if (loaded.every((s) => !s.unavailable)) lastRead.current = loaded;
        return loaded;
      },
    };
  }, [lastVisit, clientId]);
  const offer: ReuseOffer = { visit: sources, last: { ...last, bringAll: !canCopyLastVisit || blocks.length > 0 ? null : canCopyLastVisit === "unavailable" ? "unavailable" : () => setBringing(true) } };

  useEffect(() => {
    if (!autoEditBlockId || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(FAST_CHART_PARAM)) return;
    url.searchParams.delete(FAST_CHART_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [autoEditBlockId]);

  const openBlank = () => {
    if (!closeOthers()) return;
    setReuseFrom(null);
    setReselectFrom(false);
    setReuseSource(null);
    setFormKey((k) => k + 1);
    setAdding(true);
  };
  const addButton = (
    <button
      type="button"
      onClick={openBlank}
      data-testid="add-settings-block-cta"
      className="self-start rounded-md border border-dashed border-neutral-300 px-4 py-3 text-sm font-medium text-neutral-700 hover:border-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
    >
      {blocks.length === 0
        ? "+ Add settings block to start charting"
        : "+ Add settings block"}
    </button>
  );

  const recorded = (
    <div key="recorded" data-recorded="" className="contents">
      {view === "new" ? <RecordedHeading blocks={blocks} /> : <SessionTreatmentTime blocks={blocks} />}
      {convertCheckFailed && blocks.some((b) => b.machine_mode_key === XCELL_MULTIPLEX_MODE_KEY) && (
        <p role="status" data-testid="earlier-readings-unchecked" className={`text-sm text-amber-700 dark:text-amber-400 ${view === "new" ? "px-4 pb-2.5" : ""}`}>
          Could not check for earlier readings on the MultiPlex areas. Reload to try again.
        </p>
      )}
      {blocks.map((block) => (
        <BlockSection
          key={block.id}
          block={block}
          sessionId={sessionId}
          clientId={clientId}
          clientTagLabels={clientTagLabels}
          probeLotSuggestions={probeLotSuggestions}
          probeLotInventory={probeLotInventory}
          autoEdit={block.id === autoEditBlockId}
          nativeReadings={nativeReadings}
          nativeUnitNames={nativeUnitNames}
          multiplexConvertOffer={multiplexOffer}
          pendingTwinId={pendingConversions.get(block.id) ?? null}
          disabledInSettings={disabledInSettings(block, machineSwitches)}
          pendingTwin={blocks.find((b) => b.id === pendingConversions.get(block.id)) ?? null}
          earlier={switchedTarget(block.id) ? (earlierReadings.byNewId[block.id] ?? null) : null}
          earlierUnavailable={switchedTarget(block.id) && !earlierReadings.ok}
          newAreaOpen={adding}
          openForms={openForms}
          closeOthers={closeOthers}
          slot={view === "new" ? slot : null}
          onSlotted={setSlotted}
          reuseOffer={offer}
          sources={sources.filter((s) => s.blockId === block.id)}
          onReuse={reuseFromCard}
          draftScope={draftScope}
          openKept={openKept}
        />
      ))}

      {orphanEntries.length > 0 && (
        <section className="rounded-lg border border-amber-300 bg-amber-50 p-5 dark:border-amber-700 dark:bg-amber-950/30">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
            Unassigned entries
          </h3>
          <p className="mt-1 text-xs text-amber-900 dark:text-amber-100">
            These entries do not belong to a treatment area. Edit each to
            assign it.
          </p>
          <ul className="mt-3 flex flex-col gap-2">
            {orphanEntries.map((e) => (
              <li key={e.id}>
                <ElectrolysisEntryRow entry={e} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {view === "new" && (!adding || blocks.length > 0) && addButton}
    </div>
  );

  const editor = (
    <div key="editor" data-new-editor={adding || slotted ? "open" : ""} className="contents">
      {(adding || slotted) && <div id="new-settings-block" tabIndex={-1} aria-label={slotted ? slotted.name : "New treatment block"} role="group" className="scroll-mt-28 outline-hidden" />}
      <div ref={setSlot} data-editor-slot="" className="contents" />
      {bringing && <CopyPreviousAreasPanel clientId={clientId} sessionId={sessionId} previewOnly onClose={() => setBringing(false)} />}
      {adding ? (
        <BlockSetupForm
          key={formKey}
          copyLandingId={formKey === 0 && blocks.some((b) => b.id === autoEditBlockId) ? autoEditBlockId : null}
          copyFrom={reuseFrom}
          reuseFrom={reuseSource}
          reuseOffer={offer}
          reselect={reselectFrom}
          copyFromSetup={reuseDeviceId ? {
            readings: reuseReadings?.readings ?? [],
            unavailable: reuseReadings?.unavailable ?? true,
            unitName: nativeUnitNames[reuseDeviceId] ?? null,
          } : undefined}
          sessionId={sessionId}
          clientId={clientId}
          previousBlock={previousBlock}
          savedBlocks={blocks}
          priorProbe={priorProbe}
          probeLotSuggestions={probeLotSuggestions}
          probeLotInventory={probeLotInventory}
          defaultPrimaryArea={blocks.length === 0 && !planAreaUsed ? defaultPrimaryArea : null}
          defaultMachineFrequency={defaultMachineFrequency ?? null}
          multiplexOffer={multiplexOffer}
          openMachineForNewArea={openMachineForNewArea}
          soleMachine={soleMachine}
          openForms={openForms}
          draftScope={draftScope}
          nativeReadings={nativeReadings}
          onCancel={() => setAdding(false)}
          onSavedAddAnother={() => {
            setReuseSource(null);
            setReuseFrom(null);
            setReselectFrom(false);
            setOpenedAfterSave(true);
            setPlanAreaUsed(true);
            setFormKey((k) => k + 1);
            setAdding(true);
          }}
          openedAfterSave={openedAfterSave}
        />
      ) : view !== "new" && addButton}
    </div>
  );

  return <div data-chart-blocks="" className="flex flex-col gap-6">{view === "new" ? [editor, recorded] : [recorded, editor]}</div>;
}

function BlockSection({
  block,
  sessionId,
  clientId,
  clientTagLabels,
  probeLotSuggestions = { byKey: {}, byLabel: {} },
  probeLotInventory = [],
  autoEdit = false,
  nativeReadings = {},
  nativeUnitNames = {},
  multiplexConvertOffer = null,
  pendingTwinId = null,
  pendingTwin = null,
  earlier = null,
  earlierUnavailable = false,
  disabledInSettings: markedDisabled = false,
  newAreaOpen = false,
  openForms,
  closeOthers,
  slot,
  onSlotted,
  reuseOffer,
  sources,
  onReuse,
  draftScope = null,
  openKept,
}: {
  earlier?: EarlierReadings | null;
  earlierUnavailable?: boolean;
  draftScope?: string | null;
  openKept: (open: () => void) => void;
  slot: HTMLElement | null;
  onSlotted: Dispatch<SetStateAction<{ id: string; name: string } | null>>;
  reuseOffer: ReuseOffer;
  sources: ReuseSource[];
  onReuse: (source: ReuseSource) => void;
  newAreaOpen?: boolean;
  openForms: OpenForms;
  closeOthers: () => boolean;
  disabledInSettings?: boolean;
  pendingTwinId?: string | null;
  pendingTwin?: Props["blocks"][number] | null;
  multiplexConvertOffer?: { deviceId: string } | null;
  nativeReadings?: Record<string, { readings: RecordedReading[]; unavailable: boolean }>;
  nativeUnitNames?: Record<string, string>;
  block: SessionBlockWithEntries;
  sessionId: string;
  clientId: string;
  clientTagLabels: ReadonlyArray<string>;
  probeLotSuggestions?: ProbeLotSuggestions;
  probeLotInventory?: ProbeLotOption[];
  autoEdit?: boolean;
}) {
  const [editing, setEditing] = useState(autoEdit);
  const sectionRef = useRef<HTMLElement | null>(null);
  const isNewView = useChartingView() === "new";
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current === editing) return;
    wasEditing.current = editing;
  }, [editing]);

  useEffect(() => {
    if (!autoEdit || isNewView) return;
    sectionRef.current?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (autoEdit && !wasEditing.current && closeOthers()) setEditing(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEdit]);
  useOpenForKeptDraft(
    // Constraint: an interrupted switch shows its Finish offer, which the open form would hide.
    draftScope && !pendingTwinId ? { scope: draftScope, clientId, sessionId, blockId: block.id } : null,
    [savedAreaOf(block, nativeReadings, true)],
    () => { if (!editing) openKept(() => setEditing(true)); },
  );
  const [addingPass, setAddingPass] = useState(false);

  const params: TreatmentParams = useMemo(
    () => ({
      mode: block.mode,
      apilus_modality: block.apilus_modality,
      energy_level: block.energy_level,
      minutes_performed: block.minutes_performed,
      probe_type: block.probe_type,
      probe_size: block.probe_size,
      machine_frequency: block.machine_frequency,
    }),
    [block],
  );

  const hideFrequency = isNewView;
  const paramsLine = useMemo(() => {
    const parts: string[] = [];
    const mLabel = ELECTROLYSIS_MODES.find((m) => m.value === block.mode)?.label;
    if (mLabel) parts.push(mLabel);
    if (block.apilus_modality) parts.push(apilusModalityLabel(block.apilus_modality));
    if (block.energy_level != null) parts.push(`EL ${block.energy_level}`);
    if (block.machine_frequency && !hideFrequency) parts.push(block.machine_frequency);
    if (block.minutes_performed != null) {
      parts.push(`${block.minutes_performed} min`);
    }
    return parts.join(" · ");
  }, [block, hideFrequency]);

  const probeLine = useMemo(() => {
    const lot = block.probe_lot_number?.trim()
      ? `Lot #${block.probe_lot_number.trim()}${
          block.probe_lot_confirmed ? " (confirmed)" : ""
        }`
      : null;
    if (block.probe_label) {
      return lot ? `${block.probe_label} · ${lot}` : block.probe_label;
    }
    const legacy: string[] = [];
    if (block.probe_type) legacy.push(block.probe_type);
    if (block.probe_size) legacy.push(block.probe_size);
    if (lot) legacy.push(lot);
    return legacy.length > 0 ? legacy.join(" · ") : null;
  }, [block]);

  const entriesSorted = useMemo(
    () =>
      [...block.electrolysis_entries].sort(
        (a, b) =>
          new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
      ),
    [block.electrolysis_entries],
  );

  const title = blockAreaTitle(block);
  const open = editing ? `Edit ${title.text}` : addingPass ? `Add pass to ${title.text}` : null;
  useEffect(() => {
    if (!isNewView || !open) return;
    onSlotted({ id: block.id, name: open });
    return () => onSlotted((now) => (now?.id === block.id ? null : now));
  }, [isNewView, open, block.id, onSlotted]);

  const flat = Boolean(block.primary_area && block.primary_area.trim().length > 0);
  const machineRecord = isNativeMachineBlock(block) && nativeReadings[block.id] ? (
    <MachineRecordedSetups
      readings={nativeReadings[block.id]!.readings}
      unavailable={nativeReadings[block.id]!.unavailable}
      catalogue={MACHINE_CATALOGUE}
      unitNames={nativeUnitNames}
    />
  ) : null;
  const removeArea = (
    <RemoveAreaButton
      action={removeSessionAreaAction}
      blockId={block.id}
      sessionId={sessionId}
      clientId={clientId}
      areaLabel={title.text}
      passCount={block.electrolysis_entries.length}
    />
  );
  const removePass = (e: ElectrolysisEntry, idx: number) => (
    <RemovePassButton
      action={deleteElectrolysisEntryAction}
      entryId={e.id}
      sessionId={sessionId}
      clientId={clientId}
      ariaLabel={entriesSorted.length > 1 ? `Remove pass ${idx + 1}` : "Remove pass"}
    />
  );

  return (
    <section
      ref={sectionRef}
      id={`area-${block.id}`}
      data-testid={`area-section-${block.id}`}
      data-editing={editing ? "true" : "false"}
      data-recorded-card={isNewView ? "" : undefined}
      className="flex flex-col gap-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950"
    >
      {pendingTwinId && (isNewView || !editing) && (() => {
        const split = finishCarriedSplit(block, entriesSorted, pendingTwin, pendingTwin?.electrolysis_entries ?? []);
        const groups = legacyReadingGroups(block, entriesSorted);
        return (
          <MultiplexPendingBanner clientId={clientId} sessionId={sessionId} blockId={block.id} legacyUpdatedAt={block.updated_at} legacyPassIds={entriesSorted.filter((e) => !e.deleted_at).map((e) => e.id)} twinBlockId={pendingTwinId} carried={split.carried} groups={split.history.length > 0 ? [{ title: "Values the MultiPlex area does not hold", rows: split.history }, ...groups] : groups} passCount={legacyPassCount(entriesSorted.filter((e) => !e.deleted_at))} />
        );
      })()}
      {editing && (
        <Movable key="edit" to={slot}>
        <BlockSetupForm
          reuseOffer={reuseOffer}
          sessionId={sessionId}
          clientId={clientId}
          previousBlock={null}
          block={block}
          firstEntry={entriesSorted[0] ?? null}
          livePassIds={entriesSorted.filter((e) => !e.deleted_at).map((e) => e.id)}
          probeLotSuggestions={probeLotSuggestions}
          probeLotInventory={probeLotInventory}
          initialAreas={resolveBlockAreas(block.structured_areas ?? [], {
            primary_area: block.primary_area,
            side: block.side,
          })}
          multiplexConvertOffer={multiplexConvertOffer}
          newAreaOpen={newAreaOpen}
          openForms={openForms}
          draftScope={draftScope}
          nativeReadings={nativeReadings}
          onCancel={() => setEditing(false)}
        />
        </Movable>
      )}
      {isNewView ? (
        <RecordedCard
          block={block}
          title={title}
          entries={entriesSorted}
          probeLine={probeLine ? `Probe: ${probeLine}` : null}
          disabledInSettings={markedDisabled}
          native={isNativeMachineBlock(block) ? nativeReadings[block.id] ?? null : null}
          unitName={block.studio_machine_id ? nativeUnitNames[block.studio_machine_id] ?? null : null}
          sources={sources}
          onEdit={() => { if (editing || closeOthers()) setEditing(true); }}
          onAddPass={() => { if (addingPass || closeOthers()) setAddingPass(true); }}
          onReuse={onReuse}
          record={machineRecord}
          passFinding={(entry, passNumber, finding) => (
            <SavedPassFinding
              key={JSON.stringify([entry.id, block.updated_at, finding])}
              target={{ clientId, sessionId, blockId: block.id, entryId: entry.id, expectedUpdatedAt: block.updated_at, finding }}
              passNumber={passNumber}
              closeOthers={closeOthers}
            />
          )}
          removePass={removePass}
          removeArea={removeArea}
        />
      ) : !editing && (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <SectionLabel size="caption">
                <span data-recorded-label={title.placeholder ? "missing" : ""}>{title.placeholder ? "Area not recorded" : "Recorded area"}</span>
              </SectionLabel>
              <h3
                className={
                  title.placeholder
                    ? "text-base font-normal text-neutral-400 dark:text-neutral-500"
                    : "text-lg font-medium"
                }
              >
                {title.text}
              </h3>
              {markedDisabled ? (
                <span data-testid={`area-machine-disabled-${block.id}`} className="w-fit rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-semibold text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
                  Disabled in Settings
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-start justify-end gap-3">
              <button
                type="button"
                onClick={() => { if (closeOthers()) setEditing(true); }}
                data-testid={`edit-area-${block.id}`}
                className="text-xs text-neutral-500 underline hover:text-neutral-900 dark:hover:text-neutral-100"
              >
                Edit
              </button>
              {removeArea}
            </div>
          </div>

          {paramsLine && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {paramsLine}
            </p>
          )}

          {probeLine && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Probe: {probeLine}
            </p>
          )}

          {(() => {
            const numbing = numbingDisplay(
              block.numbing_status,
              block.numbing_notes,
            );
            if (!numbing) return null;
            return (
              <div data-recorded-short="" className="text-sm text-neutral-600 dark:text-neutral-400">
                <p>{numbing.label}</p>
                {numbing.note && (
                  <p className="whitespace-pre-wrap text-neutral-500">
                    Numbing notes: {numbing.note}
                  </p>
                )}
              </div>
            );
          })()}

          {block.tolerance_rating != null && (
            <p data-recorded-short="" className="text-sm text-neutral-600 dark:text-neutral-400">
              <span className="text-neutral-500">Client tolerance: </span>
              {toleranceLabel(block.tolerance_rating)}
            </p>
          )}
          {(() => {
            const chipReactionLabels = new Set(
              block.electrolysis_entries
                .flatMap((e) => reactionLabelsFromChips(e.observation_chips))
                .map((l) => l.toLowerCase()),
            );
            const legacyReaction =
              isReactionType(block.reaction_type) &&
              !chipReactionLabels.has(
                reactionTypeLabel(block.reaction_type).toLowerCase(),
              )
                ? reactionTypeLabel(block.reaction_type)
                : null;
            if (!legacyReaction && !block.reaction_notes) return null;
            return (
              <p className="text-sm text-neutral-500">
                {[
                  legacyReaction ? `Legacy skin response: ${legacyReaction}` : null,
                  block.reaction_notes
                    ? `Legacy response note: ${block.reaction_notes}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            );
          })()}
          {(block.caution_for_next_session || block.caution_note) && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Caution for next session
              {block.caution_note ? `: ${block.caution_note}` : ""}
            </p>
          )}

          {machineRecord}

          {entriesSorted.length === 0 ? (
            <p className="text-xs text-neutral-500">No entries yet.</p>
          ) : (
            <>
            <ul className="flex flex-col gap-2">
              {entriesSorted.map((e, idx) => {
                const entryArea =
                  e.areas && e.areas.length > 0 ? e.areas.join(" · ") : e.area;
                const hideArea =
                  flat && entryArea === block.primary_area;
                return (
                  <li
                    key={e.id}
                    className={
                      idx > 0
                        ? "border-t border-neutral-100 pt-3 dark:border-neutral-800"
                        : undefined
                    }
                  >
                    <ElectrolysisEntryRow
                      entry={e}
                      treatmentParams={params}
                      block={block}
                      variant={flat ? "readings" : "full"}
                      hideArea={hideArea}
                      label={
                        flat && entriesSorted.length > 1
                          ? `Pass ${idx + 1}`
                          : undefined
                      }
                      action={removePass(e, idx)}
                    />
                  </li>
                );
              })}
            </ul>
            </>
          )}

          {!addingPass && (
            <button
              type="button"
              onClick={() => setAddingPass(true)}
              data-testid={`add-pass-${block.id}`}
              className="self-start rounded-md border border-dashed border-neutral-300 px-3 py-2 text-sm font-medium text-neutral-700 hover:border-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
            >
              + Add another pass
            </button>
          )}
        </>
      )}
      {addingPass && (isNewView || !editing) && (
        <Movable key="pass" to={slot}>
          <div data-pass-editor="" className={isNewView ? "contents" : "flex flex-col gap-2"}>
            <SimplifiedEntryForm
              block={block}
              areaLabel={title.text}
              ownAreas={resolveBlockAreas(block.structured_areas ?? [], { primary_area: block.primary_area, side: block.side }).map((a) => a.area)}
              reuseOffer={reuseOffer}
              openForms={openForms}
              onClose={() => setAddingPass(false)}
              sessionId={sessionId}
              clientId={clientId}
              clientTagLabels={clientTagLabels}
            />
            {!isNewView && (
              <button
                type="button"
                onClick={() => setAddingPass(false)}
                className="self-start text-xs text-neutral-500 underline hover:text-neutral-900 dark:hover:text-neutral-100"
              >
                Done
              </button>
            )}
          </div>
        </Movable>
      )}
      {(earlier || earlierUnavailable) && <EarlierReadingsSection blockId={block.id} earlier={earlier} />}
    </section>
  );
}

function EarlierReadingsSection({ blockId, earlier }: { blockId: string; earlier: EarlierReadings | null }) {
  const groups = earlier ? earlierReadingGroups(earlier) : [];
  return (
    <section data-testid={`earlier-readings-${blockId}`} aria-label={EARLIER_READINGS_TITLE} className="flex flex-col gap-3 rounded-md border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <h4 className="text-sm font-semibold">{EARLIER_READINGS_TITLE}</h4>
      {!earlier ? (
        <p className="text-sm text-amber-700 dark:text-amber-400">{EARLIER_READINGS_UNAVAILABLE}</p>
      ) : groups.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">No readings were recorded on the earlier area.</p>
      ) : (
        groups.map((g) => (
          <div key={g.title} className="flex flex-col gap-1">
            <h5 className="text-sm font-medium">{g.title}</h5>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm text-neutral-700 dark:text-neutral-300">
              {g.rows.map((r, i) => (
                <div key={`${r.label}-${i}`} className="contents">
                  <dt className="text-neutral-500 dark:text-neutral-400">{r.label}</dt>
                  <dd>{r.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))
      )}
    </section>
  );
}
