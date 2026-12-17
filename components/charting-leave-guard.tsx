"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { leaveDialogCopy } from "@/lib/sessions/leave-dialog-copy";
import { useUnsavedGuard } from "@/lib/sessions/use-unsaved-guard";

export function ChartLeaveGuard({ dirty }: { dirty: boolean }) {
  const [attempt, setAttempt] = useState<{ proceed: () => void; dirtyCount: number } | null>(null);
  useUnsavedGuard(dirty, (proceed, dirtyCount) => setAttempt({ proceed, dirtyCount }));
  const copy = leaveDialogCopy(attempt?.dirtyCount ?? 1);
  return (
    <ConfirmDialog
      open={attempt !== null}
      title={copy.title}
      description={copy.description}
      confirmLabel="Leave"
      cancelLabel="Stay"
      onConfirm={() => {
        const go = attempt?.proceed;
        setAttempt(null);
        go?.();
      }}
      onCancel={() => setAttempt(null)}
    />
  );
}
