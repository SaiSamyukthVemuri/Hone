"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { leaveDialogCopy } from "@/lib/sessions/leave-dialog-copy";
import { useUnsavedGuard } from "@/lib/sessions/use-unsaved-guard";

export function ChartLeaveGuard({ dirty }: { dirty: boolean }) {
  const [attempt, setAttempt] = useState<{ proceed: () => void; dirtyCount: number; keptCount: number } | null>(null);
  useUnsavedGuard(dirty, (proceed, dirtyCount, keptCount) => setAttempt({ proceed, dirtyCount, keptCount }));
  if (attempt === null) return null;
  const copy = leaveDialogCopy(attempt.dirtyCount, attempt.keptCount);
  return createPortal(
    <ConfirmDialog
      open
      title={copy.title}
      description={copy.description}
      confirmLabel="Leave"
      cancelLabel="Stay"
      onConfirm={() => {
        const go = attempt.proceed;
        setAttempt(null);
        go();
      }}
      onCancel={() => setAttempt(null)}
    />,
    document.body,
  );
}
