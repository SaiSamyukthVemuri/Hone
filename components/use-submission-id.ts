"use client";

import { useRef } from "react";

export function useSubmissionId() {
  const pending = useRef<string | null>(null);
  return (fd: FormData) => {
    const id = pending.current ??= crypto.randomUUID();
    fd.set("submission_id", id);
    return () => {
      if (pending.current === id) pending.current = null;
    };
  };
}
