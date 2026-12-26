"use client";

import type { ReactNode } from "react";
import { displayArea } from "@/lib/sessions/display-area";
import { numbingDisplay, isReactionType, reactionTypeLabel, toleranceLabel } from "@/lib/sessions/clinical-response";
import { reactionLabelsFromChips } from "@/lib/sessions/reaction-unified";
import { resolveDisplayChips } from "@/lib/observation-chips";
import { isNativeMachineBlock } from "@/lib/machines/legacy-machine";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import type { SessionBlockWithEntries } from "@/lib/supabase/queries";
import type { ElectrolysisEntry } from "@/lib/types/database";
import { recordedSettings } from "@/lib/sessions/recorded-settings";
import { reuseSourceName, type ReuseSource } from "@/lib/sessions/reuse-settings";
import { formatMinutes, summarizeTreatmentTime } from "@/lib/sessions/treatment-time-summary";
import { buttonClasses } from "@/components/ui/button";
import { Icon } from "./icons";
import { SourceDetails } from "./reuse-actions";
import styles from "./workspace.module.css";

const quiet = buttonClasses({ variant: "quiet", size: "sm" });

export function RecordedHeading({ blocks }: { blocks: SessionBlockWithEntries[] }) {
  const time = summarizeTreatmentTime(blocks);
  if (time.areaCount === 0) return null;
  const blocksWord = time.areaCount === 1 ? "block" : "blocks";
  const total = time.areasWithMinutes === 0 ? `${time.areaCount} ${blocksWord} · no minutes recorded`
    : time.areasWithMinutes < time.areaCount ? `${formatMinutes(time.recordedMinutes)} on ${time.areasWithMinutes} of ${time.areaCount} ${blocksWord}`
    : `${formatMinutes(time.recordedMinutes)} · ${time.areaCount} ${blocksWord}`;
  return (
    <div className={styles.recordedHead} data-testid="recorded-heading">
      <h2>Recorded treatments</h2>
      <p>{total}</p>
      {time.overlapRecorded && (
        <p className={styles.recordedNote}>Some areas were recorded at the same time, so this sum can be more than the time that passed.</p>
      )}
    </div>
  );
}

function Pass({ entry, block, label, sources, onReuse, probe = null, blockChips = [] }: {
  probe?: ReactNode;
  blockChips?: string[];
  entry: ElectrolysisEntry;
  block: SessionBlockWithEntries;
  label: string | null;
  sources: ReuseSource[];
  onReuse: (source: ReuseSource) => void;
}) {
  const native = isNativeMachineBlock(block);
  const own = Boolean(entry.mode && block.mode && entry.mode !== block.mode);
  const shown = native ? null : recordedSettings(block, entry, null);
  const area = entry.areas && entry.areas.length > 0 ? entry.areas.map(displayArea).join(" · ") : displayArea(entry.area ?? "");
  const otherArea = area && area !== displayArea(block.primary_area ?? "") ? area : null;
  const readings = [
    own ? [shown?.mode, shown?.modality, shown?.energyLevel].filter(Boolean).join(" ") : null,
    ...(shown?.readings ?? []),
    entry.hairs_treated != null ? `${entry.hairs_treated} hairs` : null,
  ].filter(Boolean).join(" · ");
  const { chips: found, note } = resolveDisplayChips(entry.observation_chips, entry.comments);
  const chips = [...found, ...blockChips];
  const source = label ? sources.find((s) => s.key === `${block.id}:${entry.id}`) : null;
  const empty = !native && !readings && found.length === 0 && !note;
  return (
    <li>
      {(label || otherArea) && (
        <p className={styles.passHead}>
          <span>{[label, otherArea].filter(Boolean).join(" · ")}</span>
          {source && (
            <button type="button" className={quiet} onClick={() => onReuse(source)} aria-label={`Reuse the settings of ${reuseSourceName(source)}`} data-testid={`reuse-pass-${entry.id}`}><Icon name="repeat" />Reuse</button>
          )}
        </p>
      )}
      {readings && <p className="tabular-nums">{readings}</p>}
      {empty && <p className="text-fg-muted">No readings recorded.</p>}
      {probe}
      <Chips labels={chips} />
      {note && <p className="whitespace-pre-wrap">{note}</p>}
    </li>
  );
}

function Chips({ labels }: { labels: string[] }) {
  return labels.length === 0 ? null : <p className={styles.chips}>{labels.map((c) => <span key={c}>{c}</span>)}</p>;
}

export function RecordedCard({ block, title, entries, probeLine, disabledInSettings, native, unitName, sources, onEdit, onAddPass, onReuse, removePass, removeArea, record }: {
  block: SessionBlockWithEntries;
  title: { text: string; placeholder: boolean };
  entries: ElectrolysisEntry[];
  probeLine: string | null;
  disabledInSettings: boolean;
  native: { readings: RecordedReading[]; unavailable: boolean } | null;
  unitName: string | null;
  sources: ReuseSource[];
  onEdit: () => void;
  onAddPass: () => void;
  onReuse: (source: ReuseSource) => void;
  removePass: (entry: ElectrolysisEntry, index: number) => ReactNode;
  removeArea: ReactNode;
  record: ReactNode;
}) {
  const live = entries.filter((e) => e.deleted_at == null);
  const several = live.length > 1;
  const shown = recordedSettings(block, null, native ? { readings: native.readings, unitName } : null);
  const settings = [shown.machine, shown.mode, shown.modality, shown.energyLevel].filter(Boolean).join(" · ");
  const numbing = numbingDisplay(block.numbing_status, block.numbing_notes);
  const chipReactions = new Set(live.flatMap((e) => reactionLabelsFromChips(e.observation_chips)).map((l) => l.toLowerCase()));
  const reaction = isReactionType(block.reaction_type) && !chipReactions.has(reactionTypeLabel(block.reaction_type).toLowerCase())
    ? reactionTypeLabel(block.reaction_type) : null;
  const single = sources.length === 1 ? sources[0] : null;
  const probe = probeLine && <p data-recorded-probe="">{probeLine}</p>;
  const blockChips = [
    numbing?.label,
    block.tolerance_rating != null ? `Tolerance: ${toleranceLabel(block.tolerance_rating)}` : null,
  ].filter((c): c is string => Boolean(c));
  return (
    <>
      <div className={styles.cardHead}>
        <h3 data-recorded-label={title.placeholder ? "missing" : ""}>{title.placeholder ? "Area not recorded" : title.text}</h3>
        {block.minutes_performed != null && <span className="tabular-nums">{block.minutes_performed} min</span>}
      </div>
      {disabledInSettings && <p data-testid={`area-machine-disabled-${block.id}`} className={styles.chips}><span>Disabled in Settings</span></p>}
      {settings && <p data-testid={`recorded-settings-${block.id}`}>{settings}</p>}
      {native?.unavailable && <p role="status">This area&apos;s machine readings could not be loaded. Reload to try again.</p>}
      {native && shown.readings.length > 0 && <p className="tabular-nums" data-testid={`recorded-readings-${block.id}`}>{shown.readings.join(" · ")}</p>}
      {live.length !== 1 && probe}
      {live.length !== 1 && <Chips labels={blockChips} />}
      {live.length === 0 ? <p className="text-fg-muted">No entries yet.</p> : (
        <ul>
          {live.map((e, i) => (
            <Pass key={e.id} entry={e} block={block} label={several ? `Pass ${i + 1}` : null} sources={sources} onReuse={onReuse} probe={several ? null : probe} blockChips={several ? [] : blockChips} />
          ))}
        </ul>
      )}
      {numbing?.note && <p className="whitespace-pre-wrap">{numbing.note}</p>}
      {(reaction || block.reaction_notes) && (
        <p>{[reaction ? `Legacy skin response: ${reaction}` : null, block.reaction_notes ? `Legacy response note: ${block.reaction_notes}` : null].filter(Boolean).join(" · ")}</p>
      )}
      {(block.caution_for_next_session || block.caution_note) && (
        <p className="text-sm text-amber-700 dark:text-amber-400">Caution for next session{block.caution_note ? `: ${block.caution_note}` : ""}</p>
      )}
      <div className={styles.cardActions}>
        <button type="button" className={quiet} onClick={onEdit} data-testid={`edit-area-${block.id}`} aria-label={`Edit ${title.text}`}><Icon name="pencil" />Edit</button>
        <button type="button" className={quiet} onClick={onAddPass} data-testid={`add-pass-${block.id}`} aria-label={`Add pass to ${title.text}`}><Icon name="plus" />Add pass</button>
        {single && (single.hasExcludedReadings && !single.unavailable ? (
          <details className="open:basis-full">
            <summary className={`${quiet} list-none`} data-testid={`reuse-area-${block.id}`} aria-label={`Review before reuse of ${reuseSourceName(single)}`}>
              <Icon name="repeat" />Review before reuse
            </summary>
            <div className="flex flex-col items-start gap-1 px-2 py-1 text-sm">
              <p>Some recorded readings cannot be reused. Check these settings{unitName ? ` for ${unitName}` : ""}.</p>
              <SourceDetails source={single} />
              <button type="button" className={quiet} onClick={(event) => {
                event.currentTarget.closest("details")!.open = false;
                onReuse(single);
              }}>Reuse these settings</button>
            </div>
          </details>
        ) : (
          <button type="button" className={quiet} disabled={single.unavailable} onClick={() => onReuse(single)} data-testid={`reuse-area-${block.id}`} aria-label={`Reuse the settings of ${reuseSourceName(single)}`}><Icon name="repeat" />Reuse</button>
        ))}
        <details className={styles.cardMore}>
          <summary className={quiet} aria-label={`More for ${title.text}`}>More</summary>
          <div>
            {record}
            {live.map((e, i) => <div key={e.id}>{removePass(e, i)}</div>)}
            {removeArea}
          </div>
        </details>
      </div>
    </>
  );
}
