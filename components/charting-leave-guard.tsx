"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { leaveDialogCopy } from "@/lib/sessions/leave-dialog-copy";
import { useUnsavedGuard } from "@/lib/sessions/use-unsaved-guard";

export function ChartLeaveGuard({ dirty }: { dirty: boolean }) {
  const [attempt, setAttempt] = useState<{ proceed: () => void; dirtyCount: number; keptCount: number; machineAgain: boolean } | null>(null);
  useUnsavedGuard(dirty, (proceed, dirtyCount, keptCount, machineAgain) => setAttempt({ proceed, dirtyCount, keptCount, machineAgain }));
  if (attempt === null) return null;
  const copy = leaveDialogCopy(attempt.dirtyCount, attempt.keptCount, attempt.machineAgain);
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
