"use client";

import { useChartRailRequest } from "./chart-rail";
import { useChartingView } from "@/components/charting-view-context";
import { disabledInSettings } from "@/lib/machines/enabled-machines";
import type { StudioMachineSettings } from "@/lib/machines/studio-machine-settings";
import type { PreviousVisitProbe } from "@/lib/sessions/previous-visit-probe";
import { useEffect, useMemo, useRef, useState } from "react";
import { FAST_CHART_PARAM } from "@/lib/sessions/fast-chart-start";
import type { ProbeLotSuggestions } from "@/lib/record-keeping/probe-lot-suggestion";
import type { ProbeLotOption } from "@/lib/record-keeping/probe-lot-inventory";
import type {
  ElectrolysisEntry,
  SessionBlock,
  SessionBlockArea,
} from "@/lib/types/database";
import { resolveBlockAreas, formatAreaLabel } from "@/lib/sessions/block-areas";
import { displayArea } from "@/lib/sessions/display-area";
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
import { sessionBlockSideLabel } from "@/lib/sessions/side-labels";
import { ElectrolysisEntryRow } from "@/components/entry-row";
import { MachineRecordedSetups } from "@/components/machines/machine-recorded-setups";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { isNativeMachineBlock } from "@/lib/machines/legacy-machine";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { BlockSetupForm } from "./block-setup-form";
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

function areaTitle(
  block: SessionBlock & { structured_areas?: SessionBlockArea[] },
): { text: string; placeholder: boolean } {
  const structured = resolveBlockAreas(block.structured_areas ?? [], {
    primary_area: block.primary_area,
    side: block.side,
  });
  if ((block.structured_areas?.length ?? 0) > 0 && structured.length > 0) {
    const base = structured.map((a) => formatAreaLabel(a)).join(" · ");
    const detail = block.custom_area_detail?.trim();
    return {
      text: detail ? `${base} · ${detail}` : base,
      placeholder: false,
    };
  }
  const area = displayArea(block.primary_area?.trim() ?? "");
  if (area && area.length > 0) {
    const extras: string[] = [];
    if (block.side && block.side !== "n/a") {
      const label = sessionBlockSideLabel(block.side);
      if (label) extras.push(label);
    }
    const detail = block.custom_area_detail?.trim();
    if (detail && detail.length > 0) extras.push(detail);
    return {
      text: extras.length > 0 ? `${area} · ${extras.join(" · ")}` : area,
      placeholder: false,
    };
  }
  const name = block.block_name?.trim();
  if (name && name.length > 0) return { text: name, placeholder: false };
  return { text: `Treatment area ${block.sort_order}`, placeholder: true };
}

type Props = {
  priorProbe?: PreviousVisitProbe | null;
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
  machineSwitches?: StudioMachineSettings | null;
  probeLotSuggestions?: ProbeLotSuggestions;
  probeLotInventory?: ProbeLotOption[];
  autoEditBlockId?: string | null;
  startAdding?: boolean;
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
  machineSwitches = null,
  priorProbe,
  probeLotSuggestions = { byKey: {}, byLabel: {} },
  probeLotInventory = [],
  autoEditBlockId = null,
  startAdding = false,
}: Props) {
  const view = useChartingView();
  const [adding, setAdding] = useState(() => startAdding || (view === "new" && blocks.length === 0));
  const [seenView, setSeenView] = useState(view);
  if (seenView !== view) {
    setSeenView(view);
    if (view === "new" && blocks.length === 0) setAdding(true);
  }
  const railRequest = useChartRailRequest();
  const [seenRail, setSeenRail] = useState(railRequest?.n ?? 0);
  const [reuseFrom, setReuseFrom] = useState<SessionBlockWithEntries | null>(null);
  const [reselectFrom, setReselectFrom] = useState(false);
  const [formKey, setFormKey] = useState(0);
  if (railRequest && railRequest.n !== seenRail) {
    setSeenRail(railRequest.n);
    if (!adding) {
      const copies = railRequest.kind === "reuse" || railRequest.kind === "reselect";
      setReuseFrom(copies ? blocks.find((b) => b.id === railRequest.blockId) ?? null : null);
      setReselectFrom(railRequest.kind === "reselect");
      setFormKey((k) => k + 1);
      setAdding(true);
    }
  }
  const [wasAdding, setWasAdding] = useState(adding);
  if (wasAdding !== adding) {
    setWasAdding(adding);
    if (!adding) {
      setReuseFrom(null);
      setReselectFrom(false);
    }
  }
  useEffect(() => {
    if (seenRail === 0) return;
    document.getElementById("new-settings-block")?.scrollIntoView({ block: "start" });
  }, [seenRail]);
  const previousBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null;
  const reuseDeviceId = reuseFrom?.studio_machine_id ?? null;
  const reuseReadings = reuseFrom && reuseDeviceId ? nativeReadings[reuseFrom.id] : null;
  const pendingConversions = pendingMultiplexConversions(blocks, convertClaims, convertClaimsOk);
  const stillPending = new Set(pendingConversions.values());
  const switchedTarget = (id: string) => convertClaimsOk && convertClaims.some((c) => c.newId === id) && !stillPending.has(id);

  useEffect(() => {
    if (!autoEditBlockId || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(FAST_CHART_PARAM)) return;
    url.searchParams.delete(FAST_CHART_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [autoEditBlockId]);

  return (
    <div className="flex flex-col gap-6">
      <SessionTreatmentTime blocks={blocks} />
      {convertCheckFailed && blocks.some((b) => b.machine_mode_key === XCELL_MULTIPLEX_MODE_KEY) && (
        <p role="status" data-testid="earlier-readings-unchecked" className="text-sm text-amber-700 dark:text-amber-400">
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

      {adding && <div id="new-settings-block" className="scroll-mt-28" aria-hidden="true" />}
      {adding ? (
        <BlockSetupForm
          key={formKey}
          copyLandingId={formKey === 0 && blocks.some((b) => b.id === autoEditBlockId) ? autoEditBlockId : null}
          copyFrom={reuseFrom}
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
          defaultPrimaryArea={blocks.length === 0 ? defaultPrimaryArea : null}
          defaultMachineFrequency={defaultMachineFrequency ?? null}
          multiplexOffer={multiplexOffer}
          openMachineForNewArea={openMachineForNewArea}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          data-testid="add-settings-block-cta"
          className="self-start rounded-md border border-dashed border-neutral-300 px-4 py-3 text-sm font-medium text-neutral-700 hover:border-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
        >
          {blocks.length === 0
            ? "+ Add settings block to start charting"
            : "+ Add settings block"}
        </button>
      )}
    </div>
  );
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
}: {
  earlier?: EarlierReadings | null;
  earlierUnavailable?: boolean;
  newAreaOpen?: boolean;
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

  useEffect(() => {
    if (!autoEdit) return;
    sectionRef.current?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (autoEdit) setEditing(true);
  }, [autoEdit]);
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

  const hideFrequency = useChartingView() === "new";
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

  const title = areaTitle(block);

  const flat = Boolean(block.primary_area && block.primary_area.trim().length > 0);

  return (
    <section
      ref={sectionRef}
      id={`area-${block.id}`}
      data-testid={`area-section-${block.id}`}
      data-editing={editing ? "true" : "false"}
      className="flex flex-col gap-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950"
    >
      {pendingTwinId && !editing && (() => {
        const split = finishCarriedSplit(block, entriesSorted, pendingTwin, pendingTwin?.electrolysis_entries ?? []);
        const groups = legacyReadingGroups(block, entriesSorted);
        return (
          <MultiplexPendingBanner clientId={clientId} sessionId={sessionId} blockId={block.id} legacyUpdatedAt={block.updated_at} legacyPassIds={entriesSorted.filter((e) => !e.deleted_at).map((e) => e.id)} twinBlockId={pendingTwinId} carried={split.carried} groups={split.history.length > 0 ? [{ title: "Values the MultiPlex area does not hold", rows: split.history }, ...groups] : groups} passCount={legacyPassCount(entriesSorted.filter((e) => !e.deleted_at))} />
        );
      })()}
      {editing ? (
        <BlockSetupForm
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
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <SectionLabel size="caption">
                {title.placeholder ? "Area not recorded" : "Recorded area"}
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
                onClick={() => setEditing(true)}
                data-testid={`edit-area-${block.id}`}
                className="text-xs text-neutral-500 underline hover:text-neutral-900 dark:hover:text-neutral-100"
              >
                Edit
              </button>
              <RemoveAreaButton
                action={removeSessionAreaAction}
                blockId={block.id}
                sessionId={sessionId}
                clientId={clientId}
                areaLabel={title.text}
                passCount={block.electrolysis_entries.length}
              />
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
              <div className="text-sm text-neutral-600 dark:text-neutral-400">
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
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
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

          {isNativeMachineBlock(block) && nativeReadings[block.id] ? (
            <MachineRecordedSetups
              readings={nativeReadings[block.id]!.readings}
              unavailable={nativeReadings[block.id]!.unavailable}
              catalogue={MACHINE_CATALOGUE}
              unitNames={nativeUnitNames}
            />
          ) : null}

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
                      action={
                        <RemovePassButton
                          action={deleteElectrolysisEntryAction}
                          entryId={e.id}
                          sessionId={sessionId}
                          clientId={clientId}
                          ariaLabel={
                            entriesSorted.length > 1
                              ? `Remove pass ${idx + 1}`
                              : "Remove pass"
                          }
                        />
                      }
                    />
                  </li>
                );
              })}
            </ul>
            </>
          )}

          {addingPass ? (
            <div className="flex flex-col gap-2">
              <SimplifiedEntryForm
                block={block}
                sessionId={sessionId}
                clientId={clientId}
                clientTagLabels={clientTagLabels}
              />
              <button
                type="button"
                onClick={() => setAddingPass(false)}
                className="self-start text-xs text-neutral-500 underline hover:text-neutral-900 dark:hover:text-neutral-100"
              >
                Done
              </button>
            </div>
          ) : (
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
