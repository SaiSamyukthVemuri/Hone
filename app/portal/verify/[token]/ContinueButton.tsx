"use client";

import { useSyncExternalStore } from "react";

// Constraint: no-referrer makes a pre-hydration native POST send Origin: null, which Next rejects.
const subscribeToNothing = () => () => {};

export function ContinueButton({ label = "Continue to portal" }: { label?: string } = {}) {
  const hydrated = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  return (
    <button
      type="submit"
      disabled={!hydrated}
      className="self-start inline-flex min-h-12 items-center justify-center rounded-full px-7 py-3 text-[15px] font-medium disabled:opacity-60"
      style={{
        backgroundColor: "#0A0A0A",
        color: "#FAFAF7",
      }}
    >
      {label}
    </button>
  );
}
