"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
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
  studioName,
  ownerName,
}: {
  model: OnboardingModel;
  initialOpen: boolean;
  studioName?: string;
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
        studioName={studioName}
        ownerName={ownerName}
        open={open}
        onDismiss={handleDismiss}
        onComplete={handleComplete}
      />
    </>
  );
}
