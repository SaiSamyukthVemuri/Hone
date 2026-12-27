"use client";

import { useSyncExternalStore } from "react";

const noSubscription = () => () => undefined;

export function useMountedByClient(): boolean {
  return useSyncExternalStore(noSubscription, () => true, () => false);
}
