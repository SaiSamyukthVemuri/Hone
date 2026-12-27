"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  setTreatmentImageCaptureStageAction,
  type TreatmentImageCaptureStage,
} from "./actions";
import { PHOTO_TYPES, type PhotoDetails } from "./photo-details";

type DisplayStage = Exclude<PhotoDetails["kind"], "">;
const ANNOUNCE: Record<TreatmentImageCaptureStage | "cleared", string> = {
  before: "Labelled Before",
  after: "Labelled After",
  cleared: "Label cleared",
};

type FocusTarget = TreatmentImageCaptureStage | "clear";

export function captureStageRefocusTarget(
  target: FocusTarget | null,
  stage: DisplayStage | null,
  pending: boolean,
  saveFailed: boolean,
): FocusTarget | null {
  if (pending || !target) return null;
  if (target === "clear") {
    if (stage === null) return "before";
    if (!saveFailed) return null;
  }
  return target;
}

export function CaptureStageControl({
  clientId,
  imageId,
  visitPhoto,
  stage,
}: {
  clientId: string;
  imageId: string;
  visitPhoto: boolean;
  stage: DisplayStage | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const group = useRef<HTMLDivElement | null>(null);
  const refocus = useRef<FocusTarget | null>(null);

  useEffect(() => {
    const target = captureStageRefocusTarget(refocus.current, stage, pending, error !== null);
    if (!target) return;
    const button = group.current?.querySelector<HTMLButtonElement>(`[data-stage-button="${target}"]`);
    if (!button) return;
    refocus.current = null;
    button.focus();
  }, [pending, stage, error]);

  if (!visitPhoto) return null;

  function save(next: TreatmentImageCaptureStage | null, from: FocusTarget) {
    if (next === stage) return;
    setError(null);
    refocus.current = from;
    startTransition(async () => {
      const res = await setTreatmentImageCaptureStageAction({ imageId, clientId, stage: next });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setAnnouncement(ANNOUNCE[next ?? "cleared"]);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-1" data-testid="capture-stage">
      <div className="flex flex-wrap items-center gap-2">
        {stage ? (
          <span
            className="rounded-full bg-neutral-900 px-2 py-0.5 text-xs font-medium text-white dark:bg-white dark:text-neutral-900"
            data-testid="capture-stage-badge"
          >
            {PHOTO_TYPES[stage]}
          </span>
        ) : (
          <span className="text-xs text-neutral-500">Not labelled</span>
        )}
        <div ref={group} role="group" aria-label="Taken before or after treatment" className="flex flex-wrap gap-1">
          {(["before", "after"] as const).map((s) => (
            <Button
              key={s}
              variant="quiet"
              size="sm"
              data-stage-button={s}
              aria-pressed={stage === s}
              disabled={pending}
              onClick={() => save(s, s)}
            >
              {PHOTO_TYPES[s]}
            </Button>
          ))}
          {stage && (
            <Button
              variant="quiet"
              size="sm"
              data-stage-button="clear"
              pending={pending}
              busyLabel="Clearing…"
              onClick={() => save(null, "clear")}
            >
              Clear label
            </Button>
          )}
        </div>
      </div>
      <p className="sr-only" aria-live="polite" data-testid="capture-stage-announce">
        {announcement}
      </p>
      {error && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
