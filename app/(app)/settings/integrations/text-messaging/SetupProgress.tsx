import { cx } from "@/components/ui/control-base";

const STEPS = ["Number", "Details", "Approval"] as const;
const SAID = { done: "done", current: "current step", todo: "not started" } as const;
export type SetupStep = 1 | 2 | 3;

export function StepCheck() {
  return (
    <svg data-step-check aria-hidden="true" viewBox="0 0 20 20" className="size-5 shrink-0 text-success-fg" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="10" cy="10" r="8" />
      <path d="m6.5 10.2 2.4 2.4 4.6-5" />
    </svg>
  );
}

export function SetupProgress({ step }: { step: SetupStep }) {
  return (
    <ol data-testid="setup-progress" aria-label="Setup progress" className="flex items-center gap-2 text-sm">
      {STEPS.map((label, i) => {
        const state = i + 1 < step ? "done" : i + 1 === step ? "current" : "todo";
        return (
          <li
            key={label}
            data-step={label.toLowerCase()}
            data-step-state={state}
            aria-current={state === "current" ? "step" : undefined}
            className={cx("flex min-w-0 items-center gap-2", i < STEPS.length - 1 && "flex-1")}
          >
            {state === "done" ? (
              <StepCheck />
            ) : (
              <span
                aria-hidden="true"
                className={cx("flex size-5 shrink-0 items-center justify-center rounded-full text-xs", state === "current" ? "bg-accent text-on-accent" : "border border-line-strong text-fg-muted")}
              >
                {i + 1}
              </span>
            )}
            <span className={state === "current" ? "font-semibold" : "text-fg-muted"}>{label}</span>
            <span className="sr-only">, {SAID[state]}</span>
            {i < STEPS.length - 1 ? <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-line" /> : null}
          </li>
        );
      })}
    </ol>
  );
}
