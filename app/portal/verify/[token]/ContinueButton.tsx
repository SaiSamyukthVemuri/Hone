"use client";

import { useSyncExternalStore } from "react";

// Constraint: this page is served with Referrer-Policy: no-referrer, so a native (pre-hydration) form POST carries Origin: null, which the server-action handler cannot parse; the button only submits once React handles the submit.
const subscribeToNothing = () => () => {};

export function ContinueButton() {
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
      Continue to portal
    </button>
  );
}
