"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { OnboardingModel } from "@/lib/onboarding/steps";
import { timezoneLabel } from "@/lib/studios/timezone-labels";
import {
  absorbTransportFailure,
  isServerActionTransportFailure,
} from "@/lib/reliability/server-action-transport";
import { OnboardingProgressCard } from "./OnboardingProgressCard";
import { OnboardingWizard } from "./OnboardingWizard";
import {
  completeOnboardingAction,
  dismissOnboardingAction,
  reopenOnboardingAction,
  type OnboardingActionResult,
} from "../onboarding-actions";

export function OnboardingSurface({
  model,
  initialOpen,
  studioName,
  studioAddress,
  ownerName,
}: {
  model: OnboardingModel;
  initialOpen: boolean;
  studioName?: string;
  studioAddress?: string;
  ownerName?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(initialOpen);
  const [, startTransition] = useTransition();
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("setup") !== "resume") return;
    url.searchParams.delete("setup");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);
  const [completedLocally, setCompletedLocally] = useState(false);
  const [wizardKey, setWizardKey] = useState(0);
  const [lastModel, setLastModel] = useState(model);
  if (lastModel !== model) {
    setLastModel(model);
    if (completedLocally) setCompletedLocally(false);
  }

  function handleDismiss() {
    setOpen(false);
    startTransition(() => {
      dismissOnboardingAction().catch(absorbTransportFailure);
    });
  }

  function handleComplete(destination: "dashboard" | "calendar" = "dashboard") {
    setOpen(false);
    startTransition(async () => {
      let res: OnboardingActionResult;
      try {
        res = await completeOnboardingAction();
      } catch (error) {
        if (!isServerActionTransportFailure(error)) throw error;
        return;
      }
      if (res.ok) {
        setCompletedLocally(true);
        if (destination === "calendar") router.push("/calendar");
      }
    });
  }

  function handleConfirmTimezone() {
    setWizardKey((k) => k + 1);
    handleContinue();
  }

  function handleContinue() {
    setOpen(true);
    startTransition(() => {
      reopenOnboardingAction().catch(absorbTransportFailure);
    });
  }

  return (
    <>
      {model.timezoneUnconfirmed && !completedLocally && (
        <section
          data-onboarding-timezone-required=""
          aria-label="Required: confirm your studio's timezone"
          className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-5 dark:border-amber-800 dark:bg-amber-950"
        >
          <p className="text-xs font-medium uppercase tracking-wide text-amber-800 dark:text-amber-300">Required</p>
          <h2 className="mt-1 text-lg font-medium">Confirm your studio&apos;s timezone</h2>
          <p className="mt-1 text-sm text-neutral-700 dark:text-neutral-300">
            Bookings, reminders and billing deadlines use it.
            {model.timezone.current ? ` It is set to ${timezoneLabel(model.timezone.current)} until you confirm.` : ""}
          </p>
          <button
            type="button"
            onClick={handleConfirmTimezone}
            className="mt-3 inline-flex min-h-[40px] items-center justify-center rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Confirm timezone
          </button>
        </section>
      )}
      {!model.isComplete && !completedLocally && (
        <OnboardingProgressCard model={model} onContinue={handleContinue} />
      )}
      <OnboardingWizard
        key={wizardKey}
        initialStep={wizardKey > 0 && model.timezoneUnconfirmed ? "timezone" : undefined}
        model={model}
        studioName={studioName}
        studioAddress={studioAddress}
        ownerName={ownerName}
        open={open}
        onDismiss={handleDismiss}
        onComplete={handleComplete}
      />
    </>
  );
}
