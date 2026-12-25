"use client";

import { useSyncExternalStore } from "react";

const subscribeToNothing = () => () => {};

export function useStarted(): boolean {
  return useSyncExternalStore(subscribeToNothing, () => true, () => false);
}
