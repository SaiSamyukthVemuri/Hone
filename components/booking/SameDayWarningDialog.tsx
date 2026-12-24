"use client";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { describeSameDay, type SameDayAudience, type SameDayWarning } from "@/lib/booking/same-day-shared";

export function SameDayWarningDialog({
  warning,
  audience,
  pending = false,
  error = null,
  onKeepBoth,
  onChooseAnother,
}: {
  warning: SameDayWarning | null;
  audience: SameDayAudience;
  pending?: boolean;
  error?: string | null;
  onKeepBoth: (ack: string) => void;
  onChooseAnother: () => void;
}) {
  const copy = warning ? describeSameDay(warning, audience) : null;
  return (
    <ConfirmDialog
      open={warning !== null}
      title={copy?.title ?? ""}
      description={copy?.description ?? ""}
      confirmLabel="Keep both appointments"
      cancelLabel="Choose another time"
      busyLabel="Booking…"
      pending={pending}
      error={error}
      onConfirm={() => warning && onKeepBoth(warning.ack)}
      onCancel={onChooseAnother}
    >
      {copy ? (
        <ul className="mt-3 flex flex-col divide-y divide-line rounded-lg border border-line" data-testid="same-day-warning">
          {copy.lines.map((line, i) => (
            <li key={i} className="flex flex-col gap-0.5 px-3 py-2.5">
              <span className="text-xs font-medium text-fg-muted">{line.label}</span>
              <span className="text-sm font-semibold tabular-nums">
                {line.time} · {line.duration}
              </span>
              {line.detail ? <span className="text-xs text-fg-muted">{line.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </ConfirmDialog>
  );
}
