"use client";

import { useState, type ReactNode } from "react";
import { OnlyOnceStarted } from "./only-once-started";

// Constraint: React puts a longer text back to the saved one at the start, so such a box waits for it.
export function SavedText({ saved, children }: { saved: unknown; children: ReactNode }) {
  const [waits] = useState(Boolean(saved));
  return waits ? <OnlyOnceStarted>{children}</OnlyOnceStarted> : children;
}
