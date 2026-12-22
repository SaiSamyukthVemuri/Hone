import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { setupStepAfter, setupStepHref, type SetupGuide, type SetupStep, type SetupStepStatus } from "@/lib/onboarding/setup-guide";
import { SetupActionForm } from "./setup-action-form";

const STATUS: Record<SetupStepStatus, { label: string; tone: StatusTone }> = {
  done: { label: "Done", tone: "success" },
  todo: { label: "To do", tone: "warning" },
  waiting: { label: "Waiting", tone: "neutral" },
  unavailable: { label: "Not available", tone: "neutral" },
  skipped: { label: "Later", tone: "neutral" },
  unknown: { label: "Could not check", tone: "neutral" },
};

const TEXT_LINK = cx("inline-flex min-h-11 items-center rounded-sm text-sm font-medium underline underline-offset-4 hover:text-fg-muted", FOCUS_RING);

const NEW_TAB = " (opens a new tab)";

function StepLink({ step, children, className, label }: { step: SetupStep; children: string; className: string; label?: string }) {
  if (step.newTab && step.href) {
    return (
      <a href={step.href} target="_blank" rel="noopener" className={className} aria-label={label && label + NEW_TAB}>
        {children}
        <span className="sr-only">{NEW_TAB}</span>
      </a>
    );
  }
  const href = setupStepHref(step);
  return href ? (
    <PendingLink href={href} className={cx("relative", className)} aria-label={label} pendingLabel="Opening…">
      {children}
    </PendingLink>
  ) : null;
}

function NextStep({ guide, step }: { guide: SetupGuide; step: SetupStep }) {
  const later = step.optional ? setupStepAfter(guide, step.key) : null;
  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-base font-medium">
          Next: {step.title}
          {step.optional ? <span className="font-normal text-fg-muted"> (optional)</span> : null}
        </p>
        <p className="mt-1 text-sm text-fg-muted">{step.detail}</p>
      </div>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
        {step.newTab ? (
          <StepLink step={step} className={buttonClasses({ variant: "primary" })}>{step.action}</StepLink>
        ) : (
          <SetupActionForm>{step.action}</SetupActionForm>
        )}
        {later ? <StepLink step={later} className={TEXT_LINK}>{`Do this later, go to ${later.title}`}</StepLink> : null}
      </div>
    </div>
  );
}

const shareBp = (guide: SetupGuide): number => Math.round((guide.doneCount / guide.totalCount) * 10_000);

const countText = (guide: SetupGuide): string => `${guide.doneCount} of ${guide.totalCount} steps complete`;

export function SetupGuideCard({ guide }: { guide: SetupGuide }) {
  if (!guide.next) return null;
  return (
    <div data-testid="setup-guide-card">
      <Panel title="Set up your studio" aside={countText(guide)}>
        <Progress shareBp={shareBp(guide)} tone="positive" label="Studio setup" />
        <NextStep guide={guide} step={guide.next} />
        <PendingLink href="/getting-started" className={cx("relative self-start", TEXT_LINK)}>Getting started: see every step</PendingLink>
      </Panel>
    </div>
  );
}

function NoNextStep({ guide }: { guide: SetupGuide }) {
  const held = guide.heldUpBy;
  return (
    <>
      {held ? (
        <div data-testid="setup-held-up">
          <p className="text-base font-medium">{held.title} is holding up your setup.</p>
          <p className="mt-1 text-sm text-fg-muted">{held.detail}</p>
          <StepLink step={held} className={TEXT_LINK}>{`Open ${held.title}`}</StepLink>
        </div>
      ) : null}
      {guide.steps.some((s) => s.status === "unknown") ? (
        <p className="text-sm text-fg-muted">Some steps could not be checked. Reload the page to try again.</p>
      ) : null}
    </>
  );
}

export function SetupGuidePanel({ guide }: { guide: SetupGuide }) {
  return (
    <div data-testid="setup-guide">
      <Panel title={guide.complete ? "Your studio is set up" : "Set up your studio"} aside={countText(guide)}>
        <Progress shareBp={shareBp(guide)} tone="positive" label="Studio setup" />
        {guide.complete ? (
          <SetupActionForm action="finish" variant="secondary">Go to dashboard</SetupActionForm>
        ) : guide.next ? (
          <NextStep guide={guide} step={guide.next} />
        ) : (
          <NoNextStep guide={guide} />
        )}
        <ol className="mt-1 flex flex-col divide-y divide-line border-t border-line">
          {guide.steps.map((step) => (
            <li key={step.key} data-step={step.key} aria-current={step === guide.next ? "step" : undefined} className="flex items-start justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {step.title}
                  <StatusPill tone={STATUS[step.status].tone}>{STATUS[step.status].label}</StatusPill>
                </p>
                <p className="mt-1 text-sm text-fg-muted">{step.detail}</p>
              </div>
              {step.href ? <StepLink step={step} className={cx("min-w-11 shrink-0 justify-end", TEXT_LINK)} label={`Open ${step.title}`}>Open</StepLink> : null}
            </li>
          ))}
        </ol>
      </Panel>
    </div>
  );
}
