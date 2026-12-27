"use client";

import { useEffect } from "react";
import { revealField } from "@/lib/forms/reveal-first-invalid";

export function RevealOnOpen({ targetId }: { targetId: string }) {
  useEffect(() => {
    revealField(targetId);
  }, [targetId]);
  return null;
}
