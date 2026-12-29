"use client";

import { useSubmissionId } from "@/components/use-submission-id";

import { hairsTreatedApplies } from "@/lib/machines/hairs-field";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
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
  findingRows,
  observationChipGroups,
} from "@/lib/observation-chips";
import { ConfirmDialog } from "@/components/confirm-dialog";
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
import { NewViewStep, useChartingView } from "@/components/charting-view-context";
import { savedBlockMachineLabel } from "@/lib/machines/block-machine-label";
import { SectionLabel } from "@/components/ui/section-label";
import { buttonClasses } from "@/components/ui/button";
import { reuseSourceName, type ReuseSource } from "@/lib/sessions/reuse-settings";
import { displayArea } from "@/lib/sessions/display-area";
import { recordedSettings } from "@/lib/sessions/recorded-settings";
import type { OpenForm, OpenForms } from "./block-setup-form";
import { ReadingName } from "./reading-name";
import { LAST_OTHER_MACHINE, NO_SAME_SETUP, PASS_MACHINE_READINGS, ReuseActions, type ReuseOffer } from "./reuse-actions";
import { ChartLeaveGuard } from "@/components/charting-leave-guard";

type Props = {
  block: SessionBlock;
  sessionId: string;
  clientId: string;
  clientTagLabels?: ReadonlyArray<string>;
  areaLabel?: string;
  ownAreas?: ReadonlyArray<string>;
  reuseOffer?: ReuseOffer | null;
  openForms?: OpenForms;
  onClose?: () => void;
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
  areaLabel,
  ownAreas = [],
  reuseOffer = null,
  openForms,
  onClose,
}: Props) {
  const isNewView = useChartingView() === "new";
  const [blank] = useState<Draft>(() => ({ ...emptyDraft(), areas: isNewView && ownAreas.length === 1 ? [...ownAreas] : [] }));
  const [draft, setDraft] = useState<Draft>(blank);
  const [choosingArea, setChoosingArea] = useState(blank.areas.length === 0);
  const [askDiscard, setAskDiscard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);
  const [savedLabel, setSavedLabel] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const beginSubmission = useSubmissionId();
  const answerLost = useRef(false);
  const rootRef = useRef<HTMLFormElement>(null);
  const hasMachine = Boolean(block.studio_machine_id || block.machine_profile_id);
  const machineCtx = useVisitMachineContext(isNewView && hasMachine ? { clientId, sessionId, blockId: block.id } : null);
  const machineLabel = useMemo(() => (machineCtx ? savedBlockMachineLabel(block, machineCtx) : null), [machineCtx, block]);
  const unsaved = JSON.stringify(draft) !== JSON.stringify(blank);
  useReportVisitDraft(`pass:${block.id}`, {
    machine: visitMachineLine(machineLabel, block.machine_frequency),
    draftAreas: [],
    unsaved,
    attention: error !== null || recovery !== null,
    activity: JSON.stringify(draft),
  });

  const unchanged = JSON.stringify(draft) === JSON.stringify(blank);
  const [stayed, setStayed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [askedReuse, setAskedReuse] = useState<ReuseSource | null>(null);
  const kept = { areas: draft.areas, hairs_treated: draft.hairs_treated, comments: draft.comments, observationChips: draft.observationChips };
  const readingsEntered = JSON.stringify(draft) !== JSON.stringify({ ...emptyDraft(), ...kept });
  const sameSetup = (s: ReuseSource) => s.kind !== "native" && Boolean(block.mode) && s.settings.mode === block.mode
    && (s.machine.identity?.profileId ?? null) === (block.machine_profile_id ?? null);
  function reuseReadings(source: ReuseSource) {
    const from = source.settings;
    setDraft((d) => ({
      ...d,
      thermolysisIntensityPercent: from.thermolysisIntensityPercent,
      thermolysisDurationSeconds: from.thermolysisDurationSeconds,
      galvanicMa: from.galvanicMa,
      galvanicDurationSeconds: from.galvanicDurationSeconds,
      unitsOfLye: from.unitsOfLye,
      pulse_count: from.pulseCount,
      pulse_delay: from.pulseDelay,
    }));
    setCopied(`Readings copied from ${reuseSourceName(source)}. Check them. Not saved yet.`);
  }
  const formState = useRef<OpenForm>({ close: () => true, take: () => false });
  useEffect(() => {
    formState.current = {
      close: () => {
        if (unchanged && !pending && recovery === null) {
          onClose?.();
          return true;
        }
        setStayed(true);
        rootRef.current?.scrollIntoView({ block: "start" });
        return false;
      },
      take: (source) => {
        if (pending || recovery !== null || !sameSetup(source)) return false;
        if (readingsEntered) setAskedReuse(source);
        else reuseReadings(source);
        rootRef.current?.scrollIntoView({ block: "start" });
        return true;
      },
    };
  });
  useEffect(() => {
    const forms = openForms?.current;
    const form: OpenForm = { close: () => formState.current.close(), take: (source) => formState.current.take(source) };
    forms?.add(form);
    return () => void forms?.delete(form);
  }, [openForms]);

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
    const finishSubmission = beginSubmission(fd);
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
          finishSubmission();
          setDraft(blank);
          if (isNewView && onClose) {
            onClose();
            return { status: "saved" };
          }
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

  useRegisterVisitSaver(`pass:${block.id}`, "Add pass", rootRef, () => {
    if (pending) return Promise.resolve<SaveOutcome>({ status: "held", message: "A save is already in progress." });
    if (recovery) return Promise.resolve<SaveOutcome>({ status: "held", message: recovery });
    if (answerLost.current) return Promise.resolve<SaveOutcome>({ status: "held", message: "The last attempt's result is unknown. Check the record, then save this pass with its own button." });
    if (unchanged) return Promise.resolve<SaveOutcome>({ status: "nothing" });
    let p!: Promise<SaveOutcome>;
    startTransition(async () => {
      p = buildAndSave();
      await p;
    });
    return p;
  });

  const shortNames = isNewView && block.mode !== "blend";
  const setup = recordedSettings(block, null, null);
  const setupLine = [setup.machine, setup.mode, setup.modality, setup.energyLevel].filter(Boolean).join(" · ");
  const problem = error ?? (stayed && !unchanged ? "This pass is not saved. Add it or close it first." : null);
  const notes = (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium">{ADDITIONAL_NOTES_HEADING}</span>
      <span data-grow={draft.comments} className="contents">
      <textarea
        rows={8}
        value={draft.comments}
        onChange={(e) => update("comments", e.target.value)}
        data-testid="additional-notes"
        placeholder="Add any details not covered by the findings above"
        className="w-full min-h-[12rem] resize-y rounded-md border border-neutral-300 bg-white px-3 py-3 text-base leading-relaxed outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
      />
      </span>
      <span data-field-help="" className="text-xs text-neutral-500">
        {ADDITIONAL_NOTES_HELPER}
      </span>
    </label>
  );

  return (
    <form
      ref={rootRef}
      onSubmit={submit}
      data-testid="add-pass-form"
      data-focus-editor={isNewView ? "" : undefined}
      className={isNewView ? "rounded-lg border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950" : "flex flex-col gap-4 rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-4 dark:border-neutral-700 dark:bg-neutral-900/50"}
    >
      <ChartLeaveGuard dirty={unsaved} />
      <ConfirmDialog
        open={askDiscard}
        title="Discard this pass?"
        description="What you entered here will be lost."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onConfirm={() => { setAskDiscard(false); onClose?.(); }}
        onCancel={() => setAskDiscard(false)}
      />
      {isNewView ? (
        <div data-editor-title="" className="flex items-center justify-between gap-3">
          <h3 className="text-base font-medium">{areaLabel ? `Add pass · ${areaLabel}` : "Add pass"}</h3>
          {reuseOffer && (
            <ReuseActions
              readingsOnly
              visit={reuseOffer.visit.filter(sameSetup)}
              visitNone={!block.mode ? PASS_MACHINE_READINGS : reuseOffer.visit.some(sameSetup) ? null : NO_SAME_SETUP}
              last={{
                ...reuseOffer.last, sources: reuseOffer.last.sources.filter(sameSetup), load: null, bringAll: null,
                none: !block.mode ? PASS_MACHINE_READINGS : reuseOffer.last.none ?? (reuseOffer.last.sources.some(sameSetup) ? null : LAST_OTHER_MACHINE),
              }}
              held={pending || recovery !== null}
              entered={readingsEntered}
              onCopy={reuseReadings}
              asked={askedReuse}
              onAsk={setAskedReuse}
            />
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-medium">Add another pass</h4>
        </div>
      )}
      {copied && <p data-copy-note="" role="status" className="text-sm text-fg-muted">{copied}</p>}

      {isNewView && !choosingArea ? (
        <div data-pass-area="" className="flex flex-wrap items-center gap-x-3 text-sm">
          <span className="font-medium">Area</span>
          <span>{draft.areas.map(displayArea).join(", ")}</span>
          <button type="button" onClick={() => setChoosingArea(true)} data-testid="add-pass-change-area" className={buttonClasses({ variant: "quiet", size: "sm" })}>Change</button>
        </div>
      ) : (
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">
          Areas<span className="ml-1 text-red-500">*</span>
        </span>
        <MultiChipSelector
          options={AREAS}
          values={draft.areas}
          onChange={(v) => update("areas", v)}
          otherPlaceholder="Describe area"
          pressed={isNewView}
        />
      </div>
      )}

      {isNewView && (
        <div data-step-row="">
          <NewViewStep n={2} title="Machine readings" />
          {setupLine && <span className="text-sm text-fg-muted">{setupLine}</span>}
        </div>
      )}

      <div data-readings="" className="contents">
      {(block.mode === "galv" || block.mode === "blend") && (
        <div data-reading-group={block.mode === "blend" ? "galvanic" : ""} className="flex flex-col gap-3">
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
              <span className="text-sm font-medium"><ReadingName short={shortNames}>Galvanic duration (s)</ReadingName></span>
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
              <span className="text-sm font-medium"><ReadingName short={shortNames}>Galvanic mA</ReadingName></span>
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
        <div data-reading-group={block.mode === "blend" ? "thermolysis" : ""} className="flex flex-col gap-3">
          {block.mode === "blend" && (
            <SectionLabel>
              Thermolysis
            </SectionLabel>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium"><ReadingName short={shortNames}>Thermolysis duration (s)</ReadingName></span>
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
              <span className="text-sm font-medium"><ReadingName short={shortNames}>Thermolysis intensity %</ReadingName></span>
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
          <div data-pulse="" className="flex flex-col gap-1.5">
            <span className="text-sm font-medium"><ReadingName short={isNewView}>Thermolysis pulse count</ReadingName></span>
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
              <span data-field-help="" className="self-center text-xs text-neutral-500">
                Pulses per hair (1 to {PULSE_COUNT_MAX}).
              </span>
            </div>
            {Number(draft.pulse_count) > 1 && (
              <div data-pulse-delay="" className="mt-2 flex flex-col gap-1.5">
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
                <span data-field-help="" className="text-xs text-neutral-500">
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
      </div>

      {isNewView && <div data-step-row=""><NewViewStep n={3} title="Response & observations" optional /></div>}

      <div data-findings="" className="flex flex-col gap-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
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
        <div data-field-help="">
          <span className="text-sm font-medium">
            {OBSERVATIONS_RESPONSE_HEADING}
          </span>
          <p className="text-xs text-neutral-500">
            {OBSERVATIONS_RESPONSE_HELPER}
          </p>
        </div>
        <div data-finding-groups="" className="flex flex-col gap-3">
          {observationChipGroups(MERGED_OBSERVATION_CHIPS).map((group) => findingRows(group, isNewView).map((g) => (
            <div key={g.key} role="group" aria-label={g.label} data-testid={`obs-group-${g.key}`} data-finding-row={g.key} className="flex flex-col gap-1.5">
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
                      {selected || isNewView ? c : `+ ${c}`}
                    </button>
                  );
                })}
              </div>
            </div>
          )))}
        </div>
        <div className={isNewView ? "sr-only" : "contents"}>
          <SelectedObservations chips={draft.observationChips} />
        </div>
        {!isNewView && notes}
      </div>
      {isNewView && notes}

      {!isNewView && error && (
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

      <div data-save-bar={isNewView ? "" : undefined} className="flex items-center gap-3">
        {isNewView && (
          <div data-save-message={problem || unchanged ? "" : "short"} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {problem ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">{problem}</p>
              : !unchanged && <p className="text-sm text-fg-muted">Unsaved changes</p>}
          </div>
        )}
        {isNewView && onClose && (
          <button
            type="button"
            onClick={() => { if (unchanged || recovery !== null) onClose(); else setAskDiscard(true); }}
            disabled={pending}
            data-testid="add-pass-close"
            className={buttonClasses({ variant: "quiet" })}
          >
            Cancel
          </button>
        )}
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
