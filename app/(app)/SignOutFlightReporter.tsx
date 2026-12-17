"use client";

import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";

import { useSetSignOutInFlight } from "./signout-flight";

export function SignOutFlightReporter() {
  const { pending } = useFormStatus();
  const setSignOutInFlight = useSetSignOutInFlight();
  const sawPending = useRef(false);

  useEffect(() => {
    if (pending) {
      sawPending.current = true;
      return;
    }
    if (!sawPending.current) return;
    sawPending.current = false;
    setSignOutInFlight(false);
  }, [pending, setSignOutInFlight]);

  return null;
}
