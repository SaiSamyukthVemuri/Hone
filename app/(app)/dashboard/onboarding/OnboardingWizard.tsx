"use client";

import {
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  useTransition,
} from "react";
import Link from "next/link";
import {
  ONBOARDING_STEP_ORDER,
  type OnboardingModel,
  type OnboardingStepKey,
  type OnboardingStepState,
} from "@/lib/onboarding/steps";
import {
  INITIAL_CELEBRATION_STATE,
  celebrationReducer,
  isCelebrationSpent,
} from "@/lib/onboarding/celebration-machine";
import { absorbTransportFailure } from "@/lib/reliability/server-action-transport";
import { OnboardingModal } from "./OnboardingModal";
import { Celebration } from "./Celebration";
import { ContentSwap } from "@/components/motion/content-swap";
import { CopyButton } from "@/components/copy-button";
import { StudioTimezoneSelect } from "@/components/studio-timezone-select";
import zoneLabels from "@/lib/onboarding/zone-labels.json";
import { timezoneLabel, timezoneOptionsFromLabels } from "@/lib/studios/timezone-labels";
import {
  acknowledgeWelcomeAction,
  confirmStudioTimezoneAction,
  markCelebrationShownAction,
  saveStudioDetailsAction,
  setOnboardingStepAction,
  skipPaymentsAction,
} from "../onboarding-actions";

const PRIMARY_BTN =
  "inline-flex min-h-[44px] items-center justify-center rounded-md bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200";
const SECONDARY_BTN =
  "inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 py-2.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-900";

function ProgressBar({
  steps,
  activeIndex,
}: {
  steps: OnboardingStepState[];
  activeIndex: number;
}) {
  return (
    <ol className="grid grid-cols-7 gap-1.5" aria-hidden="true">
      {steps.map((s, i) => {
        const filled = s.status === "done" || i === activeIndex;
        return (
          <li key={s.key} className="h-1.5 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
            <div
              className={`h-full origin-left bg-neutral-900 transition-transform motion-reduce:transition-none dark:bg-white ${
                filled ? "scale-x-100" : "scale-x-0"
              }`}
            />
          </li>
        );
      })}
    </ol>
  );
}

const TIMEZONE_ERRORS: Record<string, string> = {
  timezone_required: "Choose your studio's timezone.",
  timezone_invalid: "Choose a timezone from the list.",
  timezone_conflict:
    "Changing the timezone would push a blockout into a conflict with an existing calendar item. Reschedule or remove the affected appointment or block first.",
};

function CopyLinkButton({ url }: { url: string }) {
  return <CopyButton value={url} label="Copy link" copiedLabel="Copied" revealOnFail />;
}

function StatusChip({ status }: { status: OnboardingStepState["status"] }) {
  if (status === "done") {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
        ✓ Done
      </span>
    );
  }
  if (status === "skipped") {
    return (
      <span className="inline-flex items-center rounded-full bg-neutral-100 px-2.5 py-0.5 text-xs font-medium text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400">
        Skipped
      </span>
    );
  }
  return null;
}

export function OnboardingWizard({
  initialStep,
  model,
  open,
  onDismiss,
  onComplete,
  ownerName = "",
  studioName = "",
  studioAddress = "",
}: {
  model: OnboardingModel;
  initialStep?: OnboardingStepKey;
  open: boolean;
  ownerName?: string;
  studioName?: string;
  studioAddress?: string;
  onDismiss: () => void;
  onComplete: (destination?: "dashboard" | "calendar") => void;
}) {
  const [activeStep, setActiveStep] = useState<OnboardingStepKey>(
    initialStep ?? model.currentStep,
  );
  const [pending, startTransition] = useTransition();
  const [detailsStudio, setDetailsStudio] = useState(studioName);
  const [detailsAddress, setDetailsAddress] = useState(studioAddress);
  const [detailsOwner, setDetailsOwner] = useState(ownerName);
  const [detailsError, setDetailsError] = useState("");
  const [timezoneError, setTimezoneError] = useState("");
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const positionId = useId();
  const descId = useId();
  const timezoneFormId = useId();

  const active = model.steps.find((s) => s.key === activeStep) ?? model.steps[0];
  const needsOptions = open && active.key === "timezone" && active.status !== "done";
  const options = useMemo(
    () => needsOptions ? timezoneOptionsFromLabels(model.timezone.choices, zoneLabels) : [],
    [needsOptions, model.timezone.choices],
  );
  const activeIndex = ONBOARDING_STEP_ORDER.indexOf(active.key);
  const stepNumber = activeIndex + 1;
  const previousStep = useRef(active.key);
  useEffect(() => {
    if (open && previousStep.current !== active.key) titleRef.current?.focus();
    previousStep.current = active.key;
  }, [open, active.key]);
  const total = model.totalCount;
  const nextKey = ONBOARDING_STEP_ORDER[activeIndex + 1];
  const prevKey = ONBOARDING_STEP_ORDER[activeIndex - 1];

  const [celebration, dispatch] = useReducer(
    celebrationReducer,
    INITIAL_CELEBRATION_STATE,
  );

  if (celebration.seen !== model) {
    dispatch({ type: "SERVER_MODEL_ARRIVED", model });
  }

  const showConfetti =
    active.key === "done" &&
    model.shouldCelebrate &&
    !isCelebrationSpent(celebration);

  const showings = useRef(0);

  useEffect(() => {
    if (!open) dispatch({ type: "OWNER_CLOSED_AFTER_SHOWING" });
  }, [open]);

  useEffect(() => {
    if (!(open && showConfetti)) return;
    const showing = (showings.current += 1);
    dispatch({ type: "CELEBRATION_SHOWN", showing });
    dispatch({ type: "STAMP_STARTED", showing });
    startTransition(async () => {
      try {
        const res = await markCelebrationShownAction();
        dispatch(
          res.ok
            ? { type: "STAMP_SUCCEEDED", showing }
            : { type: "STAMP_REFUSED_OR_FAILED", showing },
        );
      } catch {
        dispatch({ type: "STAMP_REFUSED_OR_FAILED", showing });
      }
    });
  }, [open, showConfetti]);

  function goTo(step: OnboardingStepKey) {
    setActiveStep(step);
    startTransition(() => {
      setOnboardingStepAction(step).catch(absorbTransportFailure);
    });
  }

  function persistPointer() {
    startTransition(() => {
      setOnboardingStepAction(active.key).catch(absorbTransportFailure);
    });
  }

  return (
    <OnboardingModal
      open={open}
      onClose={onDismiss}
      labelledById={titleId}
      describedById={descId}
    >
      <div className="relative">
        {showConfetti && <Celebration />}
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1">
            <ProgressBar steps={model.steps} activeIndex={activeIndex} />
            <p id={positionId} className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
              Step {stepNumber} of {total}
              {active.key === "welcome" ? " · about 5 minutes" : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close setup"
            className="-m-2 flex h-11 w-11 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            ✕
          </button>
        </div>
      </div>

      <ContentSwap swapKey={active.key} className="mt-5">
        <div className="flex items-center gap-3">
          <h2
            id={titleId}
            ref={titleRef}
            tabIndex={-1}
            aria-describedby={positionId}
            className="font-[var(--font-fraunces)] text-2xl font-bold tracking-tight text-neutral-900 dark:text-neutral-50"
          >
            {active.title}
          </h2>
          <StatusChip status={active.status} />
        </div>
        <p
          id={descId}
          className="mt-2 text-sm leading-relaxed text-neutral-600 dark:text-neutral-300"
        >
          {active.blurb}
        </p>

        {active.key === "welcome" && (
          <ul className="mt-4 grid gap-2 text-sm text-neutral-600 dark:text-neutral-300">
            {[
              "Bookings and a public booking page",
              "Client history and treatment memory",
              "Session notes and treatment photos",
            ].map((line) => (
              <li key={line} className="flex items-start gap-2">
                <span className="mt-0.5 text-neutral-400" aria-hidden>
                  ·
                </span>
                {line}
              </li>
            ))}
          </ul>
        )}

        {active.key === "welcome" && (
          <div className="mt-4 grid gap-3 text-sm">
            <label className="grid gap-1">
              Studio name
              <input
                className="rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-900"
                maxLength={100}
                autoComplete="organization"
                placeholder="For example, My Electrolysis Studio"
                value={detailsStudio}
                onChange={(e) => setDetailsStudio(e.target.value)}
              />
            </label>
            <label className="grid gap-1">
              Your name
              <input
                className="rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-900"
                maxLength={100}
                autoComplete="name"
                placeholder="First and last name"
                value={detailsOwner}
                onChange={(e) => setDetailsOwner(e.target.value)}
              />
            </label>
            <label className="grid gap-1">
              Studio address (optional)
              <input
                className="rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-900"
                maxLength={300}
                autoComplete="street-address"
                placeholder="123 Main St, City"
                value={detailsAddress}
                onChange={(e) => setDetailsAddress(e.target.value)}
              />
              <span className="text-xs text-neutral-500 dark:text-neutral-400">
                Clients see it on your booking page and in appointment emails. Leave it blank if you work from home.
              </span>
            </label>
            {detailsError && <p role="alert">{detailsError}</p>}
          </div>
        )}

        {active.key === "timezone" && active.status === "done" && model.timezone.current && (
          <p className="mt-4 text-sm text-neutral-700 dark:text-neutral-200">
            Confirmed: {timezoneLabel(model.timezone.current)} ({model.timezone.current})
          </p>
        )}

        {active.key === "timezone" && active.status !== "done" && (
          <form
            id={timezoneFormId}
            className="mt-4 grid gap-1.5 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              setTimezoneError("");
              const chosen = new FormData(e.currentTarget).get("timezone");
              if (typeof chosen !== "string" || !chosen) {
                setTimezoneError(TIMEZONE_ERRORS.timezone_required);
                return;
              }
              startTransition(async () => {
                let saved: Awaited<ReturnType<typeof confirmStudioTimezoneAction>>;
                try {
                  saved = await confirmStudioTimezoneAction(chosen);
                } catch (error) {
                  absorbTransportFailure(error);
                  setTimezoneError("We couldn’t save your timezone. Check your connection and try again.");
                  return;
                }
                if (!saved?.ok) {
                  setTimezoneError(
                    TIMEZONE_ERRORS[saved?.error ?? ""] ?? "We couldn’t save your timezone. Try again.",
                  );
                  return;
                }
                setActiveStep("service");
              });
            }}
          >
            <label htmlFor={`${timezoneFormId}-select`} className="font-medium">
              Studio timezone
            </label>
            {model.timezone.current && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Currently set to {timezoneLabel(model.timezone.current)} ({model.timezone.current}).
              </p>
            )}
            <StudioTimezoneSelect
              id={`${timezoneFormId}-select`}
              name="timezone"
              options={options}
              current={null}
              className="rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-900"
            />
            {timezoneError && <p role="alert">{timezoneError}</p>}
          </form>
        )}

        {active.key === "booking" && active.status === "done" && model.publicBookingUrl && (
          <div className="mt-4 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-800 dark:bg-neutral-900">
            <span className="break-all text-neutral-700 dark:text-neutral-200">
              {model.publicBookingUrl}
            </span>
          </div>
        )}
      </ContentSwap>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {active.key === "welcome" && (
          <button
            type="button"
            className={PRIMARY_BTN}
            disabled={pending}
            onClick={() => {
              setDetailsError("");
              const studio = detailsStudio.trim();
              const owner = detailsOwner.trim();
              if (!studio || studio.length > 100 || !owner || owner.length > 100) {
                setDetailsError("Enter your studio name and your name (up to 100 characters each), then try again.");
                return;
              }
              const moved = detailsAddress.trim() !== studioAddress.trim();
              const changed = moved || studio !== studioName.trim() || owner !== ownerName.trim();
              if (!changed) {
                setActiveStep("timezone");
                startTransition(() => {
                  acknowledgeWelcomeAction().catch(absorbTransportFailure);
                });
                return;
              }
              startTransition(async () => {
                let saved: Awaited<ReturnType<typeof saveStudioDetailsAction>>;
                try {
                  saved = await saveStudioDetailsAction(studio, owner, ...(moved ? [detailsAddress] : []));
                } catch (error) {
                  absorbTransportFailure(error);
                  setDetailsError("We couldn’t save your details. Check your connection and try again.");
                  return;
                }
                if (!saved?.ok) {
                  setDetailsError("Enter your studio name and your name (up to 100 characters each), then try again.");
                  return;
                }
                acknowledgeWelcomeAction().catch(absorbTransportFailure);
                setActiveStep("timezone");
              });
            }}
          >
            Get started
          </button>
        )}

        {active.key === "timezone" &&
          (active.status === "done" ? (
            <button
              type="button"
              className={PRIMARY_BTN}
              disabled={pending}
              onClick={() => goTo("service")}
            >
              Continue
            </button>
          ) : (
            <button type="submit" form={timezoneFormId} className={PRIMARY_BTN} disabled={pending}>
              Confirm timezone
            </button>
          ))}

        {(active.key === "service" ||
          active.key === "availability" ||
          active.key === "booking") && (
          <>
            {active.status === "done" ? (
              <button
                type="button"
                className={PRIMARY_BTN}
                disabled={pending}
                onClick={() => nextKey && goTo(nextKey)}
              >
                Continue
              </button>
            ) : (
              active.cta && (
                <Link
                  href={active.cta.href}
                  className={PRIMARY_BTN}
                  onClick={persistPointer}
                >
                  {active.cta.label}
                </Link>
              )
            )}
            {active.key === "booking" && active.status === "done" && model.publicBookingUrl && (
              <>
                <Link
                  href={model.publicBookingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={SECONDARY_BTN}
                  onClick={persistPointer}
                >
                  Open booking page
                </Link>
                <CopyLinkButton url={model.publicBookingUrl} />
              </>
            )}
          </>
        )}

        {active.key === "payments" && (
          <>
            {active.status === "done" ? (
              <button
                type="button"
                className={PRIMARY_BTN}
                disabled={pending}
                onClick={() => goTo("done")}
              >
                Continue
              </button>
            ) : (
              <>
                {active.cta && (
                  <Link
                    href={active.cta.href}
                    className={PRIMARY_BTN}
                    onClick={persistPointer}
                  >
                    {active.cta.label}
                  </Link>
                )}
                <button
                  type="button"
                  className={SECONDARY_BTN}
                  disabled={pending}
                  onClick={() => {
                    startTransition(() => {
                      skipPaymentsAction().catch(absorbTransportFailure);
                    });
                    setActiveStep("done");
                  }}
                >
                  Skip for now
                </button>
              </>
            )}
          </>
        )}

        {active.key === "done" && (
          <>
            <button
              type="button"
              className={PRIMARY_BTN}
              disabled={pending}
              onClick={() => onComplete()}
            >
              Go to dashboard
            </button>
            {model.requiredComplete && (
              <button type="button" className={SECONDARY_BTN} disabled={pending} onClick={() => onComplete("calendar")}>
                Open calendar
              </button>
            )}
            {model.requiredComplete && model.publicBookingUrl && (
              <CopyLinkButton url={model.publicBookingUrl} />
            )}
          </>
        )}

        {activeIndex > 0 && active.key !== "done" && prevKey && (
          <button
            type="button"
            className="ml-auto text-sm text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100"
            disabled={pending}
            onClick={() => goTo(prevKey)}
          >
            Back
          </button>
        )}
      </div>
    </OnboardingModal>
  );
}
