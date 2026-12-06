"use client";

import {
  useEffect,
  useId,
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
import { CopyButton } from "@/components/copy-button";
import {
  acknowledgeWelcomeAction,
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
    <ol className="grid grid-cols-6 gap-1.5" aria-label="Setup progress">
      {steps.map((s, i) => {
        const filled = s.status === "done" || i <= activeIndex;
        return (
          <li key={s.key}>
            <div
              className={`h-1.5 w-full rounded-full ${
                filled
                  ? "bg-neutral-900 dark:bg-white"
                  : "bg-neutral-200 dark:bg-neutral-800"
              }`}
              aria-hidden
            />
          </li>
        );
      })}
    </ol>
  );
}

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

// Controlled wizard: the parent OnboardingSurface owns `open` so the pinned card
// can re-open it without a server round-trip. onDismiss = closed by the owner
// (X / backdrop / Escape); onComplete = finished from the success step.
export function OnboardingWizard({
  model,
  open,
  onDismiss,
  onComplete,
  ownerName = "",
  studioName = "",
}: {
  model: OnboardingModel;
  open: boolean;
  // The owner's current name, for the welcome step's studio details (Sam, 6 Dec: details come after payment).
  ownerName?: string;
  studioName?: string;
  onDismiss: () => void;
  onComplete: (destination?: "dashboard" | "calendar") => void;
}) {
  const [activeStep, setActiveStep] = useState<OnboardingStepKey>(
    model.currentStep,
  );
  const [pending, startTransition] = useTransition();
  const [detailsStudio, setDetailsStudio] = useState(studioName);
  const [detailsOwner, setDetailsOwner] = useState(ownerName);
  const [detailsError, setDetailsError] = useState("");
  const titleId = useId();
  const descId = useId();

  const active = model.steps.find((s) => s.key === activeStep) ?? model.steps[0];
  const activeIndex = ONBOARDING_STEP_ORDER.indexOf(active.key);
  const stepNumber = activeIndex + 1;
  const total = model.totalCount;
  const nextKey = ONBOARDING_STEP_ORDER[activeIndex + 1];
  const prevKey = ONBOARDING_STEP_ORDER[activeIndex - 1];

  // PERF-01C. The one-time celebration is driven by an explicit state machine —
  // see lib/onboarding/celebration-machine.ts for the transitions and the
  // reasoning. This component only turns React lifecycle into EVENTS.
  //
  // Why a machine and not a few flags: four successive #658 review findings were
  // the same defect — client-local state outliving or outranking fresh server
  // authority — and the last one is only reachable with flags. A model arriving
  // while the stamp is unresolved was correctly SKIPPED (it cannot have observed
  // the outcome), but the skip was recorded in a REF. A ref mutation is not a
  // render, so nothing ever reconsidered that model when the request settled and
  // the deferred transition was simply lost. Deferral without resolution is
  // discarding on a delay.
  //
  // Three things follow, and all live in the reducer rather than here:
  //   * a deferred model is RESOLVED BY THE OUTCOME — discarded on a successful
  //     stamp (it provably predates the write), applied on a refusal (nothing
  //     was written, so it is still true);
  //   * a CONFIRMED STAMP IS DURABLE: it survives a later refusal and survives
  //     its own showing being superseded, because `celebrated_at` is a fact
  //     about the studio and not about a showing;
  //   * SUPPRESSION REQUIRES THE OWNER TO HAVE CLOSED THE SHOWING THEY ARE BEING
  //     SHOWN (`closed === live`), so an old close can never spend a later,
  //     distinct celebration attempt.
  //
  // The server remains the durable authority throughout: `model.shouldCelebrate`
  // decides whether one is owed, and only `res.ok` can confirm a stamp.
  const [celebration, dispatch] = useReducer(
    celebrationReducer,
    INITIAL_CELEBRATION_STATE,
  );

  // SERVER_MODEL_ARRIVED, folded in DURING RENDER so a fresh model is applied
  // before paint rather than a frame late. Guarded by identity — a server render
  // ships a new model object over the RSC payload, a client-only re-render
  // reuses the prop — and the reducer records what it has seen, so this
  // converges after one extra render pass.
  if (celebration.seen !== model) {
    dispatch({ type: "SERVER_MODEL_ARRIVED", model });
  }

  const showConfetti =
    active.key === "done" &&
    model.shouldCelebrate &&
    !isCelebrationSpent(celebration);

  // Showing ids are allocated here, not in the reducer, so the async settlement
  // below can carry the id of the request it belongs to. A superseded reply then
  // decides nothing about the showing that replaced it. This ref is an id
  // source only: every DECISION is a dispatch, and therefore a render.
  const showings = useRef(0);

  // Reopening needs no event of its own: what matters is that a NEW showing
  // begins, which CELEBRATION_SHOWN below records with a fresh id.
  useEffect(() => {
    if (!open) dispatch({ type: "OWNER_CLOSED_AFTER_SHOWING" });
  }, [open]);

  useEffect(() => {
    if (!(open && showConfetti)) return;
    // A distinct showing of the confetti, with its own id.
    const showing = (showings.current += 1);
    dispatch({ type: "CELEBRATION_SHOWN", showing });
    dispatch({ type: "STAMP_STARTED", showing });
    startTransition(async () => {
      // The RESULT is what makes it spendable. A refusal leaves the celebration
      // owed, exactly as the server sees it — and settles any model deferred
      // behind this request instead of stranding it.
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
    // Fire once when landing on a celebratory success step.
  }, [open, showConfetti]);

  // SENTRY-FETCH-01. The step pointer, the welcome acknowledgement and the
  // payments skip are BEST-EFFORT writes: the wizard has already moved on
  // locally, and the next server model carries whatever was really persisted.
  // A request lost in transit is therefore absorbed rather than left to reject
  // unhandled. Every other rejection is re-thrown and stays visible
  // (lib/reliability/server-action-transport.ts).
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
            <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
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

      <div className="mt-5">
        <div className="flex items-center gap-3">
          <h2
            id={titleId}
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
                value={detailsOwner}
                onChange={(e) => setDetailsOwner(e.target.value)}
              />
            </label>
            {detailsError && <p role="alert">{detailsError}</p>}
          </div>
        )}

        {active.key === "booking" && active.status === "done" && model.publicBookingUrl && (
          <div className="mt-4 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-800 dark:bg-neutral-900">
            <span className="break-all text-neutral-700 dark:text-neutral-200">
              {model.publicBookingUrl}
            </span>
          </div>
        )}
      </div>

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
              // Only details the owner CHANGED are written. Unchanged ones need no request, so the welcome step's one
              // best-effort write (the acknowledgement) is all that can be lost, and the wizard still moves on locally
              // (SENTRY-FETCH-01). Edited details are the owner's own input: if their save is lost in transit, the step
              // keeps what they typed and asks them to try again rather than dropping it.
              const changed = studio !== studioName.trim() || owner !== ownerName.trim();
              startTransition(async () => {
                if (changed) {
                  let saved: Awaited<ReturnType<typeof saveStudioDetailsAction>>;
                  try {
                    saved = await saveStudioDetailsAction(studio, owner);
                  } catch (error) {
                    absorbTransportFailure(error);
                    setDetailsError("We couldn’t save your details. Check your connection and try again.");
                    return;
                  }
                  if (!saved?.ok) {
                    setDetailsError("Enter your studio name and your name (up to 100 characters each), then try again.");
                    return;
                  }
                }
                acknowledgeWelcomeAction().catch(absorbTransportFailure);
                setActiveStep("service");
              });
            }}
          >
            Get started
          </button>
        )}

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
            {/* A saved position can reach this step after a readiness regression, so the link needs the live gate too. */}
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
