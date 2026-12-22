"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { Button } from "@/components/ui/button";
import { ELECTROLYSIS_MODES, apilusModalityLabel } from "@/lib/constants";
import { DRAFT_COPY } from "@/lib/note-drafts/types";
import { findProbeOptionByKey } from "@/lib/probes";
import type { StoredBlockDraft } from "@/lib/sessions/block-draft-store";
import type { BlockSetupDraft } from "@/lib/sessions/block-setup-draft";
import { formatAreaLabel } from "@/lib/sessions/block-areas";
import { NUMBING_OPTIONS, toleranceLabel } from "@/lib/sessions/clinical-response";

const PLAIN_FIELDS: ReadonlyArray<[keyof BlockSetupDraft, string]> = [
  ["customAreaDetail", "Specifics"],
  ["energyLevel", "Energy level (EL)"],
  ["unitsOfLye", "Units of lye (UL)"],
  ["galvanicDurationSeconds", "Galvanic duration (s)"],
  ["galvanicMa", "Galvanic mA"],
  ["thermolysisDurationSeconds", "Thermolysis duration (s)"],
  ["thermolysisIntensityPercent", "Thermolysis intensity %"],
  ["probeLotNumber", "Probe lot/batch number"],
  ["hairsTreated", "Hairs treated"],
  ["minutes", "Minutes performed"],
  ["numbingNotes", "Numbing notes"],
  ["reactionNotes", "Skin response note"],
  ["cautionNote", "Caution for next session"],
  ["comments", "Additional notes"],
];

export function keptDraftLines(d: BlockSetupDraft): Array<{ label: string; value: string }> {
  const lines = [
    { label: "Areas", value: d.areas.map(formatAreaLabel).join(", ") },
    { label: "Mode", value: ELECTROLYSIS_MODES.find((m) => m.value === d.mode)?.label ?? "" },
    { label: "Modality", value: d.apilusModality ? apilusModalityLabel(d.apilusModality) : "" },
    { label: "Probe", value: findProbeOptionByKey(d.probeKey)?.displayLabel ?? "" },
    { label: "Numbing", value: d.numbingStatus ? NUMBING_OPTIONS.find((o) => o.value === d.numbingStatus)?.label ?? "" : "" },
    { label: "Observations", value: d.observationChips.join(", ") },
    { label: "Client tolerance", value: d.toleranceRating ? toleranceLabel(Number(d.toleranceRating)) : "" },
    ...PLAIN_FIELDS.map(([name, label]) => ({ label, value: String(d[name] ?? "") })),
  ];
  return lines.filter((l) => l.value.trim() !== "");
}

export function KeptBlockDraft({ offer, current, isEdit, replacesTyping, busy, onRestore, onDiscard }: {
  offer: StoredBlockDraft;
  current: boolean;
  isEdit: boolean;
  replacesTyping: boolean;
  busy: boolean;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  const [asking, setAsking] = useState<"restore" | "discard" | null>(null);
  return (
    <section
      aria-label="Unsaved text"
      data-testid="kept-block-draft"
      data-restorable={current ? "true" : "false"}
      className="flex flex-col gap-3 rounded-md border border-neutral-300 bg-neutral-50 p-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
    >
      <div role="status">
        <p className="font-medium">Unsaved text from <FormattedDateTime iso={offer.savedAt} /></p>
        <p className="text-neutral-600 dark:text-neutral-400">
          {current
            ? "You left before saving. Restoring puts it back in the form. It does not save it."
            : isEdit
              ? "This area changed after you typed this, so it cannot be restored. Copy what you need, then discard it."
              : "Another area was saved after you typed this, so it cannot be restored. Copy what you need, then discard it."}
        </p>
      </div>
      {!current && (
        <dl className="flex flex-col gap-1" data-testid="kept-block-draft-text">
          {keptDraftLines(offer.fields).map((l) => (
            <div key={l.label}>
              <dt className="text-xs text-neutral-500">{l.label}</dt>
              <dd className="select-text whitespace-pre-wrap break-words">{l.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap gap-2">
        {current && (
          <Button variant="primary" disabled={busy} data-testid="kept-block-draft-restore" onClick={() => (replacesTyping ? setAsking("restore") : onRestore())}>
            Restore
          </Button>
        )}
        <Button disabled={busy} data-testid="kept-block-draft-discard" onClick={() => setAsking("discard")}>
          Discard
        </Button>
      </div>
      <ConfirmDialog
        open={asking !== null}
        title={asking === "restore" ? "Replace what you just typed?" : DRAFT_COPY.discardConfirmTitle}
        description={asking === "restore"
          ? "Restoring replaces the changes you made since you came back."
          : "The unsaved text cannot be brought back. What is saved in the chart stays as it is."}
        confirmLabel={asking === "restore" ? "Restore" : "Discard"}
        onConfirm={() => {
          const act = asking === "restore" ? onRestore : onDiscard;
          setAsking(null);
          act();
        }}
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}
