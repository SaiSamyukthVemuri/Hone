"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { SETUP_STATE_LABEL, setupSteps, type SetupFacts, type SetupStep, type SetupStepState } from "./setup-steps";

const TONE: Record<SetupStepState, StatusTone> = {
  not_started: "neutral",
  in_progress: "info",
  completed: "success",
  pending_approval: "info",
  action_required: "warning",
  rejected: "danger",
  temporarily_unavailable: "neutral",
  active: "success",
};

const succeeded = (state: SetupStepState) => state === "completed" || state === "active";

export function StepCheck() {
  return (
    <svg data-step-check aria-hidden="true" viewBox="0 0 20 20" className="size-5 shrink-0 text-success-fg" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="10" cy="10" r="8" />
      <path d="m6.5 10.2 2.4 2.4 4.6-5" />
    </svg>
  );
}

function StepOpen() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5 shrink-0 text-fg-muted" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="10" cy="10" r="8" />
    </svg>
  );
}

export function SetupSteps({ steps }: { steps: SetupStep[] }) {
  if (steps.length === 0) return null;
  const current = steps.find((s) => !succeeded(s.state) && s.state !== "not_started");
  return (
    <section data-testid="setup-steps" aria-labelledby="setup-steps-heading" className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <h3 id="setup-steps-heading" className="text-sm font-semibold">Setup progress</h3>
      <ol className="flex flex-col gap-3">
        {steps.map((step) => (
          <li key={step.id} data-step={step.id} data-step-state={step.state} aria-current={step === current ? "step" : undefined} className="flex items-start gap-3 text-sm">
            {succeeded(step.state) ? <StepCheck /> : <StepOpen />}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={step === current ? "font-semibold" : undefined}>{step.label}</span>
                <StatusPill tone={TONE[step.state]}>{SETUP_STATE_LABEL[step.state]}</StatusPill>
              </div>
              {step.note ? <span className="text-xs text-fg-muted">{step.note}</span> : null}
            </div>
          </li>
        ))}
      </ol>
      <p aria-live="polite" className="sr-only">
        {steps.filter((s) => succeeded(s.state)).length} of {steps.length} steps done.
        {current ? ` Now: ${current.label}, ${SETUP_STATE_LABEL[current.state]}.` : ""}
      </p>
    </section>
  );
}

type LiveFacts = Partial<Pick<SetupFacts, "path" | "mobileVerified" | "openStep">>;
const NoteProgress = createContext<(live: LiveFacts) => void>(() => {});
export const useNoteProgress = () => useContext(NoteProgress);

export function SetupProgress({ facts, children }: { facts: SetupFacts; children: ReactNode }) {
  const [live, setLive] = useState<LiveFacts>({});
  const note = useCallback((next: LiveFacts) => setLive((now) => ({ ...now, ...next })), []);
  return (
    <NoteProgress.Provider value={note}>
      <SetupSteps steps={setupSteps({ ...facts, ...live })} />
      {children}
    </NoteProgress.Provider>
  );
}
