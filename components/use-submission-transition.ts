"use client";

import { useRef, useTransition } from "react";

export function useSubmissionTransition() {
  const [pending, start] = useTransition();
  const running = useRef(false);

  function submit(action: () => Promise<void>) {
    if (running.current || pending) return;
    running.current = true;
    start(async () => {
      try {
        await action();
      } finally {
        running.current = false;
      }
    });
  }

  return [pending, submit, () => running.current || pending] as const;
}
