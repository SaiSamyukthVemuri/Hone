"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SuccessCheck } from "@/components/ui/success-check";

export const SAVED_VISIBLE_MS = 3000;

export type SaveFeedbackState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string };

export function useSaveFeedback() {
  const [state, setState] = useState<SaveFeedbackState>({ kind: "idle" });
  const timer = useRef<number | null>(null);

  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  useEffect(() => clearTimer, []);

  const saving = useCallback(() => {
    clearTimer();
    setState({ kind: "saving" });
  }, []);
  const saved = useCallback(() => {
    clearTimer();
    setState({ kind: "saved" });
    timer.current = window.setTimeout(() => setState({ kind: "idle" }), SAVED_VISIBLE_MS);
  }, []);
  const failed = useCallback((message: string) => {
    clearTimer();
    setState({ kind: "error", message });
  }, []);
  const reset = useCallback(() => {
    clearTimer();
    setState({ kind: "idle" });
  }, []);

  return { state, saving, saved, failed, reset };
}

export function SaveStatus({ state, savedLabel = "Saved" }: { state: SaveFeedbackState; savedLabel?: string }) {
  if (state.kind === "error") {
    return (
      <p role="alert" className="text-sm text-red-700 dark:text-red-400">
        {state.message}
      </p>
    );
  }
  return (
    <p role="status" aria-live="polite" className="flex min-h-5 items-center gap-1.5 text-sm text-neutral-600 dark:text-neutral-400">
      {state.kind === "saved" && <SuccessCheck />}
      {state.kind === "saving" ? "Saving…" : state.kind === "saved" ? savedLabel : ""}
    </p>
  );
}
