"use client";

import { useRef, useState, useTransition } from "react";
import type { OnboardingModel } from "@/lib/onboarding/steps";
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
}: {
  model: OnboardingModel;
  initialOpen: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [, startTransition] = useTransition();
  const [completedLocally, setCompletedLocally] = useState(false);
  const lastModel = useRef(model);
  if (lastModel.current !== model) {
    lastModel.current = model;
    if (completedLocally) setCompletedLocally(false);
  }

  function handleDismiss() {
    setOpen(false);
    startTransition(() => {
      dismissOnboardingAction().catch(absorbTransportFailure);
    });
  }

  function handleComplete() {
    setOpen(false);
    startTransition(async () => {
      let res: OnboardingActionResult;
      try {
        res = await completeOnboardingAction();
      } catch (error) {
        if (!isServerActionTransportFailure(error)) throw error;
        return;
      }
      if (res.ok) setCompletedLocally(true);
    });
  }

  function handleContinue() {
    setOpen(true);
    startTransition(() => {
      reopenOnboardingAction().catch(absorbTransportFailure);
    });
  }

  return (
    <>
      {!model.isComplete && !completedLocally && (
        <OnboardingProgressCard model={model} onContinue={handleContinue} />
      )}
      <OnboardingWizard
        model={model}
        open={open}
        onDismiss={handleDismiss}
        onComplete={handleComplete}
      />
    </>
  );
}
