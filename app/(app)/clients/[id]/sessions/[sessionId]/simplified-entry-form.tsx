"use client";

import { hairsTreatedApplies } from "@/lib/machines/hairs-field";
import { useMemo, useRef, useState, useTransition } from "react";
import { useRegisterVisitSaver, type SaveOutcome } from "@/components/charting-visit-save";
import {
  AREAS,
  PULSE_COUNT_DEFAULT,
  PULSE_COUNT_MAX,
  PULSE_COUNT_MIN,
  PULSE_DELAY_DEFAULT,
  PULSE_DELAY_MIN,
  PULSE_DELAY_MAX,
} from "@/lib/constants";
import type { SessionBlock } from "@/lib/types/database";
import {
  isChipSelected,
  toggleFindingChip,
  MERGED_OBSERVATION_CHIPS,
  observationChipGroups,
} from "@/lib/observation-chips";
import { SelectedObservations } from "@/components/selected-observations";
import {
  OBSERVATIONS_RESPONSE_HEADING,
  OBSERVATIONS_RESPONSE_HELPER,
  ADDITIONAL_NOTES_HEADING,
  ADDITIONAL_NOTES_HELPER,
} from "@/lib/sessions/charting-labels";
import { pickSavedLabel } from "@/lib/saved-label";
import { MultiChipSelector } from "@/components/multi-chip-selector";
import { addElectrolysisEntryAction } from "./actions";
import { useReportVisitDraft, useVisitMachineContext, visitMachineLine } from "@/components/charting-visit-draft";
import { useChartingView } from "@/components/charting-view-context";
import { savedBlockMachineLabel } from "@/lib/machines/block-machine-label";
import { SectionLabel } from "@/components/ui/section-label";
import { ChartLeaveGuard } from "@/components/charting-leave-guard";

type Props = {
  block: SessionBlock;
  sessionId: string;
  clientId: string;
  clientTagLabels?: ReadonlyArray<string>;
};

type Draft = {
  areas: string[];
  thermolysisIntensityPercent: string;
  thermolysisDurationSeconds: string;
  galvanicMa: string;
  galvanicDurationSeconds: string;
  unitsOfLye: string;
  pulse_count: string;
  pulse_delay: string;
  hairs_treated: string;
  comments: string;
  observationChips: string[];
};

function emptyDraft(): Draft {
  return {
    areas: [],
    thermolysisIntensityPercent: "",
    thermolysisDurationSeconds: "",
    galvanicMa: "",
    galvanicDurationSeconds: "",
    unitsOfLye: "",
    pulse_count: String(PULSE_COUNT_DEFAULT),
    pulse_delay: String(PULSE_DELAY_DEFAULT),
    hairs_treated: "",
    comments: "",
    observationChips: [],
  };
}

export function SimplifiedEntryForm({
  block,
  sessionId,
  clientId,
  clientTagLabels = [],
}: Props) {
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);
  const [savedLabel, setSavedLabel] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const answerLost = useRef(false);
  const isNewView = useChartingView() === "new";
  const hasMachine = Boolean(block.studio_machine_id || block.machine_profile_id);
  const machineCtx = useVisitMachineContext(isNewView && hasMachine ? { clientId, sessionId, blockId: block.id } : null);
  const machineLabel = useMemo(() => (machineCtx ? savedBlockMachineLabel(block, machineCtx) : null), [machineCtx, block]);
  const unsaved = JSON.stringify(draft) !== JSON.stringify(emptyDraft());
  useReportVisitDraft(`pass:${block.id}`, {
    machine: visitMachineLine(machineLabel, block.machine_frequency),
    draftAreas: [],
    unsaved,
    attention: error !== null || recovery !== null,
    activity: JSON.stringify(draft),
  });

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function bumpPulse(delta: number) {
    const current = parseInt(draft.pulse_count, 10);
    const base = Number.isFinite(current) ? current : PULSE_COUNT_DEFAULT;
    const next = Math.min(
      PULSE_COUNT_MAX,
      Math.max(PULSE_COUNT_MIN, base + delta),
    );
    update("pulse_count", String(next));
  }

  function buildAndSave(): Promise<SaveOutcome> {
    if (recovery) return Promise.resolve({ status: "held", message: recovery });
    setError(null);
    const formEl = rootRef.current;
    if (formEl && !formEl.checkValidity()) {
      formEl.reportValidity();
      const message = "Check the highlighted fields: a value is out of range.";
      setError(message);
      return Promise.resolve({ status: "failed", message });
    }
    if (draft.areas.length === 0) {
      setError("Pick at least one area.");
      return Promise.resolve({ status: "failed", message: "Pick at least one area." });
    }

    const fd = new FormData();
    fd.set("session_id", sessionId);
    fd.set("client_id", clientId);
    fd.set("block_id", block.id);
    fd.set("areas", JSON.stringify(draft.areas));
    fd.set("mode", block.mode ?? "");
    fd.set("apilus_modality", block.apilus_modality ?? "");
    fd.set("energy_level", block.energy_level != null ? String(block.energy_level) : "");
    fd.set(
      "minutes_performed",
      block.minutes_performed != null ? String(block.minutes_performed) : "",
    );
    fd.set("probe_type", block.probe_type ?? "");
    fd.set("probe_size", block.probe_size ?? "");
    fd.set("machine_frequency", block.machine_frequency ?? "");
    fd.set("thermolysis_intensity_percent", draft.thermolysisIntensityPercent);
    fd.set("thermolysis_duration_seconds", draft.thermolysisDurationSeconds);
    fd.set("galvanic_ma", draft.galvanicMa);
    fd.set("galvanic_duration_seconds", draft.galvanicDurationSeconds);
    fd.set("units_of_lye", draft.unitsOfLye);
    fd.set("pulse_count", draft.pulse_count);
    fd.set("pulse_delay_seconds", draft.pulse_delay);
    fd.set("hairs_treated", draft.hairs_treated);
    fd.set("comments", draft.comments);
    fd.set("observation_chips", JSON.stringify(draft.observationChips));

    return (async (): Promise<SaveOutcome> => {
      try {
        const res = await addElectrolysisEntryAction(fd);
        answerLost.current = false;
        if (res.ok) {
          setDraft(emptyDraft());
          setSavedLabel(pickSavedLabel());
          window.setTimeout(() => setSavedLabel(null), 1500);
          return { status: "saved" };
        }
        if (res.code === "unverified") {
          setRecovery(res.error);
          return { status: "held", message: res.error };
        }
        setError(res.error);
        return { status: "failed", message: res.error };
      } catch {
        answerLost.current = true;
        const message = "That did not save.";
        setError(message);
        return { status: "unknown" };
      }
    })();
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    startTransition(async () => {
      await buildAndSave();
    });
  }

  const rootRef = useRef<HTMLFormElement>(null);
  useRegisterVisitSaver(`pass:${block.id}`, "Add pass", rootRef, () => {
    if (pending) return Promise.resolve<SaveOutcome>({ status: "held", message: "A save is already in progress." });
    if (recovery) return Promise.resolve<SaveOutcome>({ status: "held", message: recovery });
    if (answerLost.current) return Promise.resolve<SaveOutcome>({ status: "held", message: "The last attempt's result is unknown. Check the record, then save this pass with its own button." });
    if (JSON.stringify(draft) === JSON.stringify(emptyDraft())) return Promise.resolve<SaveOutcome>({ status: "nothing" });
    let p!: Promise<SaveOutcome>;
    startTransition(async () => {
      p = buildAndSave();
      await p;
    });
    return p;
  });

  return (
    <form
      ref={rootRef}
      onSubmit={submit}
      data-testid="add-pass-form"
      className="flex flex-col gap-4 rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-4 dark:border-neutral-700 dark:bg-neutral-900/50"
    >
      <ChartLeaveGuard dirty={unsaved} />
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium">Add another pass</h4>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">
          Areas<span className="ml-1 text-red-500">*</span>
        </span>
        <MultiChipSelector
          options={AREAS}
          values={draft.areas}
          onChange={(v) => update("areas", v)}
          otherPlaceholder="Describe area"
        />
      </div>

      {(block.mode === "galv" || block.mode === "blend") && (
        <div className="flex flex-col gap-3">
          {block.mode === "blend" && (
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
                className="rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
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
                className="rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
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
                className="rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
              />
            </label>
          </div>
        </div>
      )}

      {(block.mode === "thermo" || block.mode === "blend") && (
        <div className="flex flex-col gap-3">
          {block.mode === "blend" && (
            <SectionLabel>
              Thermolysis
            </SectionLabel>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">Thermolysis duration (s)</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min={0}
                value={draft.thermolysisDurationSeconds}
                onChange={(e) =>
                  update("thermolysisDurationSeconds", e.target.value)
                }
                className="rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
              />
            </label>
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
                className="rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
              />
            </label>
          </div>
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
                value={draft.pulse_count}
                onChange={(e) => update("pulse_count", e.target.value)}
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
            {Number(draft.pulse_count) > 1 && (
              <div className="mt-2 flex flex-col gap-1.5">
                <span className="text-sm font-medium">Pulse delay</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min={PULSE_DELAY_MIN}
                    max={PULSE_DELAY_MAX}
                    value={draft.pulse_delay}
                    onChange={(e) => update("pulse_delay", e.target.value)}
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
      )}

      {(hairsTreatedApplies(machineLabel ?? block.machine_profile_id ?? null) || draft.hairs_treated.trim() !== "") && (
      <label className="flex flex-col gap-1.5 md:max-w-[16rem]">
        <span className="text-sm font-medium">Hairs treated</span>
        <input
          type="number"
          inputMode="numeric"
          step="1"
          min={0}
          value={draft.hairs_treated}
          onChange={(e) => update("hairs_treated", e.target.value)}
          placeholder="500"
          className="rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>
      )}

      <div className="flex flex-col gap-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        {clientTagLabels.length > 0 && (
          <div className="flex flex-col gap-1.5 rounded-md border border-neutral-200 bg-white px-3 py-2 dark:border-neutral-800 dark:bg-neutral-950">
            <SectionLabel>
              Client tags
            </SectionLabel>
            <div className="flex flex-wrap gap-1.5">
              {clientTagLabels.map((label) => (
                <span
                  key={label}
                  className="rounded-full bg-neutral-50 px-2.5 py-1 text-xs font-medium text-neutral-700 ring-1 ring-neutral-300 dark:bg-neutral-900 dark:text-neutral-200 dark:ring-neutral-700"
                >
                  {label}
                </span>
              ))}
            </div>
          </div>
        )}
        <div>
          <span className="text-sm font-medium">
            {OBSERVATIONS_RESPONSE_HEADING}
          </span>
          <p className="text-xs text-neutral-500">
            {OBSERVATIONS_RESPONSE_HELPER}
          </p>
        </div>
        <div className="flex flex-col gap-3">
          {observationChipGroups(MERGED_OBSERVATION_CHIPS).map((g) => (
            <div key={g.key} role="group" aria-label={g.label} data-testid={`obs-group-${g.key}`} className="flex flex-col gap-1.5">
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
                      {selected ? c : `+ ${c}`}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <SelectedObservations chips={draft.observationChips} />
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium">{ADDITIONAL_NOTES_HEADING}</span>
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

      {error && (
        <p className="text-sm text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      {recovery && (
        <div
          role="alert"
          data-testid="add-pass-recovery"
          className="flex flex-col gap-2 rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-600 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <span>{recovery}</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="self-start rounded-md border border-amber-500 px-3 py-1.5 text-xs font-medium hover:bg-amber-100 dark:hover:bg-amber-900"
          >
            Reload session
          </button>
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          data-testid="add-pass-submit"
          disabled={pending || recovery !== null}
          className="rounded-md bg-neutral-900 px-5 py-3 text-base font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {pending ? "Adding…" : "Add pass"}
        </button>
        {savedLabel && (
          <span
            className="text-sm text-green-600 dark:text-green-400"
            aria-live="polite"
          >
            {savedLabel}
          </span>
        )}
      </div>
    </form>
  );
}
