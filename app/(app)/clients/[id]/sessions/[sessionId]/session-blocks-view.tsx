"use client";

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
import { EARLIER_READINGS_TITLE, EARLIER_READINGS_UNAVAILABLE, earlierReadingGroups, type EarlierReadings } from "@/lib/machines/multiplex-earlier-readings";
import { SimplifiedEntryForm } from "./simplified-entry-form";
import { RemovePassButton } from "@/components/remove-pass-button";
import { RemoveAreaButton } from "@/components/remove-area-button";
import { deleteElectrolysisEntryAction } from "./actions";
import { removeSessionAreaAction } from "./block-actions";
import { SectionLabel } from "@/components/ui/section-label";
import { SessionTreatmentTime } from "@/components/session-treatment-time";

// Area-first view of an electrolysis session (Session Logging Phase A).
// Each session_blocks row renders as a "treatment area" section; the word
// "block" is not shown to practitioners. The section title is the chosen
// area; settings + entries follow. The underlying schema and the
// create/update actions are unchanged.

// Section title precedence (presentation only, never mutates schema):
//   1. primary_area (+ side / specifics)  , the structured area
//   2. block_name                         , legacy free-text label
//   3. "Treatment area N" placeholder     : muted; no area chosen yet
function areaTitle(
  block: SessionBlock & { structured_areas?: SessionBlockArea[] },
): { text: string; placeholder: boolean } {
  // Multi-area (0128): structured child rows take precedence: render every
  // area with its own laterality ("Left cheek · Right sideburn"). Legacy blocks
  // (no child rows) fall back to primary_area + side below.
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
  const area = block.primary_area?.trim();
  if (area && area.length > 0) {
    const extras: string[] = [];
    // PR #162. Render the user-facing label via the shared helper
    // so a saved record with side='bilateral' prints as "Both sides"
    // here too (matches the setup-form dropdown). "n/a" is filtered
    // separately because it is the explicit "side not applicable"
    // option and should not appear in the title suffix.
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
  // What each NATIVE block (machine_profile_id set) recorded, by block id, and the studio's own names for the units. The card renders these
  // instead of the legacy entry's readings, which for a native block hold only the database default (pulse_count 1).
  nativeReadings?: Record<string, { readings: RecordedReading[]; unavailable: boolean }>;
  nativeUnitNames?: Record<string, string>;
  orphanEntries: ElectrolysisEntry[];
  clientTagLabels?: ReadonlyArray<string>;
  // UI defaulting only: when creating a NEW treatment area, seed the area
  // picker with the attached treatment plan's primary_area (if any). The
  // practitioner can change it; never overrides their choice or saved data.
  defaultPrimaryArea?: string | null;
  // PR #203 (migration 0084): sticky machine frequency. Seeds NEW
  // treatment-area drafts from the practitioner's last-used value;
  // editable per area; the block row still stores the actual value.
  defaultMachineFrequency?: string | null;
  /** MultiPlex is offered to this studio (read with the page). Null = not offered. */
  multiplexOffer?: { deviceId: string } | null;
  /** The owner's machine switches apply to this studio: a NEW area opens its machine at once, on the studio default. */
  openMachineForNewArea?: boolean;
  /** Conversions recorded for this visit (the keyed create's own record), so an interrupted switch is found without matching the two areas by look. */
  convertClaims?: ReadonlyArray<ConvertClaim>;
  /** False when the conversion record could not be read: then no recovery banner is shown (never a look-alike guess). */
  convertClaimsOk?: boolean;
  /** HON-8 (option A): what each switched-from area recorded, keyed by the MultiPlex area that replaced it. Shown read-only on that area. `ok: false`: the read failed. */
  earlierReadings?: { ok: boolean; byNewId: Record<string, EarlierReadings> };
  // PR #279 (Chloe charting feedback): latest lot/batch per probe (probe_key) from the
  // studio's session blocks, auto-populated per selected probe (never auto-confirmed).
  probeLotSuggestions?: ProbeLotSuggestions;
  probeLotInventory?: ProbeLotOption[];
  // Repeat-client fast charting: the treatment area to open in TODAY'S editor
  // straight away, resolved SERVER-side against the live blocks below. Set only
  // after "Start from last session" has copied the reusable setup forward, so
  // the practitioner edits today's facts without closing a panel, scrolling
  // back down and reopening the area she just created.
  autoEditBlockId?: string | null;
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
  openMachineForNewArea = false,
  convertClaims = [],
  convertClaimsOk = false,
  earlierReadings = { ok: true, byNewId: {} },
  priorProbe,
  probeLotSuggestions = { byKey: {}, byLabel: {} },
  probeLotInventory = [],
  autoEditBlockId = null,
}: Props) {
  // Charting-usability polish (Chloe): the long settings form no longer
  // auto-renders. A session with zero saved blocks starts on a COMPACT "Add
  // settings block" CTA; opening the form is an explicit tap and Cancel returns
  // to the compact state. Opening or cancelling creates NO database row: the
  // block is written only when the practitioner saves (existing create action).
  const [adding, setAdding] = useState(false);
  const previousBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null;
  const pendingConversions = pendingMultiplexConversions(blocks, convertClaims, convertClaimsOk);
  // A MultiPlex area a FINISHED switch made (its earlier area is no longer live): the only areas whose earlier readings are looked up.
  const stillPending = new Set(pendingConversions.values());
  const switchedTarget = (id: string) => convertClaimsOk && convertClaims.some((c) => c.newId === id) && !stillPending.has(id);

  // The fast-start param is a ONE-SHOT instruction ("open the editor for the
  // area I just created"), not durable page state. Consume it here with a
  // shallow history rewrite, no router navigation, no server refetch, no extra
  // history entry, so reloading this URL later does not silently reopen an
  // editor. The editor is already open by then: BlockSection seeds its own
  // `editing` state from the prop at mount, so clearing the URL cannot close it.
  useEffect(() => {
    if (!autoEditBlockId || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(FAST_CHART_PARAM)) return;
    url.searchParams.delete(FAST_CHART_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [autoEditBlockId]);

  return (
    <div className="flex flex-col gap-6">
      {/* HON-59: summed area minutes, labelled as not visit length, not per
          practitioner and not billable. Renders nothing with no areas. */}
      <SessionTreatmentTime blocks={blocks} />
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
          pendingTwin={blocks.find((b) => b.id === pendingConversions.get(block.id)) ?? null}
          earlier={switchedTarget(block.id) ? (earlierReadings.byNewId[block.id] ?? null) : null}
          earlierUnavailable={switchedTarget(block.id) && !earlierReadings.ok}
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

      {adding ? (
        <BlockSetupForm
          sessionId={sessionId}
          clientId={clientId}
          previousBlock={previousBlock}
          savedBlocks={blocks}
          priorProbe={priorProbe}
          probeLotSuggestions={probeLotSuggestions}
          probeLotInventory={probeLotInventory}
          // PR #191 (Chloe smoke feedback): the plan-area seed applies
          // only to the FIRST treatment area of the session. Adding
          // another area starts blank; a new area is usually a
          // DIFFERENT area, and silently repeating the previous one
          // (chin -> chin when she wanted upper lip) fought her.
          defaultPrimaryArea={blocks.length === 0 ? defaultPrimaryArea : null}
          // PR #203: unlike the plan-area seed, the frequency seed
          // applies to EVERY new area; the machine rarely changes.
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
}: {
  /** HON-8 (option A): the earlier area this MultiPlex area replaced, as recorded. Read-only; rendered whether or not the area is being edited. */
  earlier?: EarlierReadings | null;
  earlierUnavailable?: boolean;
  /** HON-8: the MultiPlex look-alike of this legacy area (an interrupted switch, or a second area on purpose): the area offers to finish or keep both. */
  pendingTwinId?: string | null;
  /** The twin itself: the finish panel lists what the twin ACTUALLY holds as carried (a finish copies nothing into it). */
  pendingTwin?: Props["blocks"][number] | null;
  /** HON-8: the MultiPlex route, so a SAVED legacy area can be switched to MultiPlex by the explicit step. Not the new-area offer: it never changes how a saved native area edits. */
  multiplexConvertOffer?: { deviceId: string } | null;
  nativeReadings?: Record<string, { readings: RecordedReading[]; unavailable: boolean }>;
  nativeUnitNames?: Record<string, string>;
  block: SessionBlockWithEntries;
  sessionId: string;
  clientId: string;
  clientTagLabels: ReadonlyArray<string>;
  probeLotSuggestions?: ProbeLotSuggestions;
  probeLotInventory?: ProbeLotOption[];
  // True for the area a just-completed "Start from last session" created. Seeds
  // the INITIAL editing state only: once mounted this section owns its own open/
  // closed state exactly as before, so saving (which calls onCancel) closes it
  // and a later refresh cannot force it back open.
  autoEdit?: boolean;
}) {
  const [editing, setEditing] = useState(autoEdit);
  const sectionRef = useRef<HTMLElement | null>(null);

  // Bring the auto-opened area into view. The copy panel that sat above it has
  // just been replaced by the copied areas, so without this the practitioner
  // would land mid-page and still have to scroll: the exact step this feature
  // removes. Mount-only: it never fights a scroll position she chose herself.
  useEffect(() => {
    if (!autoEdit) return;
    sectionRef.current?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // HON-8: an area that is ALREADY on the page when it becomes the landing area (a switch retried after its first press had already made the new area) opens too.
  // Only a change of the flag opens it: a later refresh with the flag unchanged never forces it back open.
  useEffect(() => {
    if (autoEdit) setEditing(true);
  }, [autoEdit]);
  // Extra passes are optional and collapsed by default: the first reading
  // is captured on the one-page treatment-area form, so this is only for
  // additional passes on the same area.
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

  const paramsLine = useMemo(() => {
    const parts: string[] = [];
    const mLabel = ELECTROLYSIS_MODES.find((m) => m.value === block.mode)?.label;
    if (mLabel) parts.push(mLabel);
    if (block.apilus_modality) parts.push(apilusModalityLabel(block.apilus_modality));
    if (block.energy_level != null) parts.push(`EL ${block.energy_level}`);
    if (block.machine_frequency) parts.push(block.machine_frequency);
    if (block.minutes_performed != null) {
      parts.push(`${block.minutes_performed} min`);
    }
    return parts.join(" · ");
  }, [block]);

  // Probe display (Session Logging Phase B). Prefer the structured probe
  // label (migration 0041); fall back to the legacy probe_type / probe_size
  // free text so older blocks still show their probe.
  const probeLine = useMemo(() => {
    // PR #205: append the lot/batch number wherever probe details
    // show, so the health-inspection lot is visible at a glance.
    // Null-lot blocks (all legacy rows) render exactly as before.
    // PR #279: show whether the practitioner confirmed the lot for this
    // treatment. Legacy rows (probe_lot_confirmed = false) read exactly as before.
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

  // New-flow (structured-area) blocks render entries flat (readings-only),
  // because the card header already shows the area + machine/probe summary.
  // Legacy blocks without a primary_area keep the full per-entry render.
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
          // Multi-area (0128): seed the editor from the block's structured
          // areas; empty falls back to legacy primary_area + side in the form.
          initialAreas={resolveBlockAreas(block.structured_areas ?? [], {
            primary_area: block.primary_area,
            side: block.side,
          })}
          multiplexConvertOffer={multiplexConvertOffer}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            {/* PR #268 (chart parts): name the recorded treatment area, with
                an explicit "Area not recorded" eyebrow for legacy blocks that
                have no structured area. */}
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

          {/* PR #279 (migration 0095) + 0156: numbing record via the shared
              presenter. Only renders when set; legacy rows (numbing_status NULL =
              Not recorded) show nothing. The optional note shows beneath the
              label ONLY when numbing was used and a note exists. */}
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

          {/* Charting unification: reactions are ONE unified findings concept,
              new/migrated reactions render as chips in the entries above. There is
              NO "Client / skin response" reaction section. This block level shows
              only: (a) Client tolerance (its own concept), and (b) LEGACY, clearly
              labeled, un-migrated data: a legacy reaction_type not yet captured as
              a chip, and a legacy per-area response note, so old records stay
              intact and truthful without recreating a second reaction group or
              double-showing a migrated reaction. */}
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

          {/* WHAT A NATIVE AREA RECORDED belongs to the area, not to a pass: it stays on the card when the last pass is removed. */}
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
                // Flatten: for structured-area (new-flow) blocks, the card
                // header already shows the area + machine/probe summary, so
                // render entries as readings-only and suppress the area when
                // it just repeats the header. Legacy blocks (no primary_area,
                // e.g. backfilled "Main") keep the full row so their distinct
                // per-entry areas/params still show.
                const entryArea =
                  e.areas && e.areas.length > 0 ? e.areas.join(" · ") : e.area;
                const hideArea =
                  flat && entryArea === block.primary_area;
                return (
                  <li
                    key={e.id}
                    className={
                      // Light divider only BETWEEN stacked passes; the single
                      // (first) pass sits flush in the card with no rule.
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

/**
 * HON-8 (Sam, 6 Dec, option A): the earlier area's machine readings and EVERY prior pass, exactly as recorded, under the MultiPlex area that replaced it. READ-ONLY by
 * construction: text only, no control of any kind. Outside the edit/view switch, so it stays while the area is reopened for editing.
 */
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
