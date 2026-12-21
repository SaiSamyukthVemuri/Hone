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
      className="self-start px-8 py-4 text-[14px] font-medium uppercase disabled:opacity-60"
      style={{
        backgroundColor: "#0A0A0A",
        color: "#FAFAF7",
        letterSpacing: "0.1em",
      }}
    >
      {label}
    </button>
  );
}
