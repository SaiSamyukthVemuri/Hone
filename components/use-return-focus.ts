"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

export function useReturnFocus<T extends HTMLElement>(
  settledOn: unknown,
  externalAnchorRef?: RefObject<T | null>,
) {
  const ownAnchorRef = useRef<T | null>(null);
  const anchorRef = externalAnchorRef ?? ownAnchorRef;
  const armed = useRef(false);

  const arm = useCallback(() => {
    armed.current = true;
  }, []);

  useEffect(() => {
    if (!armed.current) return;
    armed.current = false;
    anchorRef.current?.focus();
  }, [settledOn]);

  return { anchorRef, arm };
}
