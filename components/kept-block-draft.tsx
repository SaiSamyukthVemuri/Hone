"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { Button } from "@/components/ui/button";
import { ELECTROLYSIS_MODES, apilusModalityLabel } from "@/lib/constants";
import { DRAFT_COPY } from "@/lib/note-drafts/types";
import { findProbeOptionByKey } from "@/lib/probes";
import type { StoredBlockDraft } from "@/lib/sessions/block-draft-store";
import type { KeptReadingsFit } from "@/lib/machines/kept-readings";
import type { BlockDraft } from "@/lib/sessions/block-draft";
import { formatAreaLabel } from "@/lib/sessions/block-areas";
import { NUMBING_OPTIONS, toleranceLabel } from "@/lib/sessions/clinical-response";
import { groupsForMode } from "@/lib/sessions/mode-scope";

const PLAIN_FIELDS: ReadonlyArray<[keyof BlockDraft, string]> = [
  ["customAreaDetail", "Specifics"],
  ["energyLevel", "Energy level (EL)"],
  ["unitsOfLye", "Units of lye (UL)"],
  ["galvanicDurationSeconds", "Galvanic duration (s)"],
  ["galvanicMa", "Galvanic mA"],
  ["thermolysisDurationSeconds", "Thermolysis duration (s)"],
  ["thermolysisIntensityPercent", "Thermolysis intensity %"],
  ["machineFrequency", "Machine frequency"],
  ["probeLotNumber", "Probe lot/batch number"],
  ["hairsTreated", "Hairs treated"],
  ["minutes", "Minutes performed"],
  ["numbingNotes", "Numbing notes"],
  ["reactionNotes", "Skin response note"],
  ["cautionNote", "Caution for next session"],
  ["comments", "Additional notes"],
];

export function keptDraftLines(d: BlockDraft, reviewNote = false): Array<{ label: string; value: string }> {
  const pulses = groupsForMode(d.mode).pulse ? d.pulseCount : "";
  const lines = [
    { label: "Areas", value: d.areas.map(formatAreaLabel).join(", ") },
    { label: "Mode", value: ELECTROLYSIS_MODES.find((m) => m.value === d.mode)?.label ?? "" },
    { label: "Modality", value: d.apilusModality ? apilusModalityLabel(d.apilusModality) : "" },
    { label: "Probe", value: findProbeOptionByKey(d.probeKey)?.displayLabel ?? "" },
    { label: "Numbing", value: d.numbingStatus ? NUMBING_OPTIONS.find((o) => o.value === d.numbingStatus)?.label ?? "" : "" },
    { label: reviewNote ? "Unconfirmed observations" : "Observations", value: d.observationChips.join(", ") },
    { label: "Client tolerance", value: d.toleranceRating ? toleranceLabel(Number(d.toleranceRating)) : "" },
    ...PLAIN_FIELDS.map(([name, label]) => ({ label, value: String(d[name] ?? "") })),
    { label: "Thermolysis pulse count", value: pulses },
    { label: "Pulse delay (s)", value: Number(pulses) > 1 ? d.pulseDelay : "" },
  ];
  return lines.filter((l) => l.value.trim() !== "");
}

const READINGS_NOTE: Record<KeptReadingsFit, string> = {
  fits: "Restoring also puts these back into the machine settings below.",
  choose: "These can only go back on the same machine and mode. Choose them below first, then press Restore.",
  changed: "This machine's setup or its saved readings changed since, so these cannot go back. Copy what you need.",
};

export function KeptBlockDraft({ offer, current, reviewNote, isEdit, replaces, readingsFit, busy, onRestore, onDiscard }: {
  offer: StoredBlockDraft;
  current: boolean;
  reviewNote: boolean;
  isEdit: boolean;
  replaces: "typed" | "copied" | null;
  readingsFit: KeptReadingsFit;
  busy: boolean;
  onRestore: (withReadings: boolean) => void;
  onDiscard: () => void;
}) {
  const [asking, setAsking] = useState<"restore" | "without" | "discard" | null>(null);
  const { readings, readingsOnly } = offer;
  const readingsFitNow = !readings || readingsFit === "fits";
  const copyOnly = !current || reviewNote;
  const restorable = !copyOnly && (readingsFitNow || !readingsOnly);
  const what = !readings ? "text" : readingsOnly ? "machine readings" : "text and machine readings";
  const pressRestore = () => {
    if (!readingsFitNow) setAsking("without");
    else if (replaces) setAsking("restore");
    else onRestore(true);
  };
  return (
    <section
      aria-label={`Unsaved ${what}`}
      data-testid="kept-block-draft"
      data-restorable={copyOnly ? "false" : "true"}
      className="flex flex-col gap-3 rounded-md border border-neutral-300 bg-neutral-50 p-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
    >
      <div role="status">
        <p className="font-medium">Unsaved {what} from <FormattedDateTime iso={offer.savedAt} /></p>
        <p className="text-neutral-600 dark:text-neutral-400">
          {reviewNote
            ? "This older draft may have turned words from a note into observations. Check it against the chart. Copy only what you need, then discard the draft."
            : current
              ? "You left before saving. Restoring puts it back in the form. It does not save it."
              : isEdit
                ? "This area changed after you typed this, so it cannot be restored. Copy what you need, then discard it."
                : "Another area was saved after you typed this, so it cannot be restored. Copy what you need, then discard it."}
        </p>
      </div>
      {copyOnly && (
        <dl className="flex flex-col gap-1" data-testid="kept-block-draft-text">
          {keptDraftLines(offer.fields, reviewNote).map((l) => (
            <div key={l.label}>
              <dt className="text-xs text-neutral-500">{l.label}</dt>
              <dd className="select-text whitespace-pre-wrap break-words">{l.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {readings && (
        <div className="flex flex-col gap-1" data-testid="kept-block-draft-readings" data-fit={readingsFit}>
          <p className="font-medium">Machine readings: {readings.unit}, {readings.mode}</p>
          {!copyOnly && <p role="status" className="text-neutral-600 dark:text-neutral-400">{READINGS_NOTE[readingsFit]}</p>}
          <dl className="flex flex-col gap-1">
            {readings.shown.map((l) => (
              <div key={l.label} className="flex flex-wrap gap-x-2">
                <dt className="text-neutral-500">{l.label}</dt>
                <dd className="select-text break-words">{l.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {restorable && (
          <Button variant="primary" disabled={busy} data-testid="kept-block-draft-restore" onClick={pressRestore}>
            Restore
          </Button>
        )}
        <Button disabled={busy} data-testid="kept-block-draft-discard" onClick={() => setAsking("discard")}>
          Discard
        </Button>
      </div>
      <ConfirmDialog
        open={asking !== null}
        title={asking === "restore" ? (replaces === "copied" ? "Replace the copied settings?" : "Replace what you just typed?") : asking === "without" ? "Restore without the machine readings?" : DRAFT_COPY.discardConfirmTitle}
        description={asking === "restore"
          ? (replaces === "copied" ? "Restoring replaces the settings you copied and anything you typed since you came back." : "Restoring replaces the changes you made since you came back.")
          : asking === "without"
          ? `Only the text goes back, without the machine readings from ${readings?.unit}, ${readings?.mode}. Those cannot be brought back after this.${replaces === "copied" ? " It also replaces the settings you copied and anything you typed since you came back." : replaces ? " It also replaces the text you typed since you came back." : ""}`
          : `The unsaved ${what} cannot be brought back. What is saved in the chart stays as it is.`}
        confirmLabel={asking === "restore" ? "Restore" : asking === "without" ? "Restore text only" : "Discard"}
        onConfirm={() => {
          setAsking(null);
          if (asking === "discard") onDiscard();
          else onRestore(asking === "restore");
        }}
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}
