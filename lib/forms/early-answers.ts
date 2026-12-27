"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const subscribeToNothing = () => () => {};

export function useStarted(): boolean {
  return useSyncExternalStore(subscribeToNothing, () => true, () => false);
}

// Constraint: React keeps an answer given before the page started in its box, but never tells the form.
export function useEarlyAnswer<F extends Field>(take: (field: F) => void) {
  const once = useRef<typeof take | null>(take);
  return useCallback((field: F | null) => {
    if (!field) return;
    once.current?.(field);
    once.current = null;
  }, []);
}
