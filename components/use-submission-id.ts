"use client";

import { useRef } from "react";

export function useSubmissionId(initialId?: string) {
  const pending = useRef<string | null>(initialId ?? null);
  return (fd: FormData) => {
    const id = pending.current ??= crypto.randomUUID();
    fd.set("submission_id", id);
    return () => {
      if (pending.current === id) pending.current = null;
    };
  };
}
