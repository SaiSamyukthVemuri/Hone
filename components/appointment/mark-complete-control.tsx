"use client";

import { useEffect, useId, useState, useTransition, type RefObject, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useKeptPress } from "@/components/kept-press";
import { buttonClasses } from "@/components/ui/button";
import { SuccessCheck } from "@/components/ui/success-check";
import type { PressGuard } from "@/components/use-press-guard";
import { markAppointmentCompleteAction } from "@/app/(app)/calendar/actions";

export const COMPLETE_CONFIRM_MESSAGE =
  "Mark this appointment completed? No payment is taken. Afterwards you can charge a saved card or record how the visit was settled.";

const GENERIC_FAILURE = "Something went wrong. Please refresh and try again.";

export type MarkAppointmentCompleteControlProps = {
  appointmentId: string;
  startsAt: string;
  notStartedHint?: string;
  block?: boolean;
  buttonClassName?: string;
  label?: string;
  testId?: string;
  externalTrigger?: RefObject<(() => void) | null>;
  checkout?: {
    visitLabel?: string;
    confirmLabel?: string;
    confirmDescription?: string;
    press?: PressGuard;
    finishAndSettle?: () => Promise<{ ok: true; message: string } | { ok: false; error: string; completed?: boolean }>;
    onSettleFailure?: (error: string) => void;
    onCompleted: () => void;
    onOpen: () => void;
    onCancel?: () => void;
    choices?: (busy: boolean) => ReactNode;
  };
};

export function MarkAppointmentCompleteControl({
  appointmentId,
  startsAt,
  notStartedHint = "Available once the appointment has started",
  block = false,
  checkout,
  buttonClassName,
  label,
  testId = "mark-appointment-complete",
  externalTrigger,
}: MarkAppointmentCompleteControlProps) {
  const reasonId = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const startsAtMs = new Date(startsAt).getTime();

  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(startsAtMs)) return;
    const remaining = startsAtMs - Date.now();
    if (remaining <= 0) return;
    const t = window.setTimeout(() => setNowTick(Date.now()), remaining + 250);
    return () => window.clearTimeout(t);
  }, [startsAtMs]);

  const canComplete = Number.isFinite(startsAtMs) && startsAtMs <= nowTick;

  function openConfirm() {
    setError(null);
    setHint(null);
    setDone(null);
    checkout?.onOpen();
    setConfirming(true);
  }

  const press = useKeptPress(checkout && !externalTrigger ? appointmentId : null, () => {
    if (canComplete && !pending) openConfirm();
  });

  useEffect(() => {
    if (!externalTrigger) return;
    externalTrigger.current = () => { if (!pending) openConfirm(); };
    return () => { externalTrigger.current = null; };
  });

  function handleCancel() {
    if (pending) return;
    setConfirming(false);
    checkout?.onCancel?.();
    setError(null);
    setHint("Cancelled, no change made.");
    window.setTimeout(() => setHint(null), 2000);
  }

  function handleConfirm() {
    if (pending) return;
    if (checkout?.press?.accepts() === false) return;
    setError(null);
    const fd = new FormData();
    fd.set("appointment_id", appointmentId);
    startTransition(async () => {
      if (checkout?.finishAndSettle) {
        try {
          const result = await checkout.finishAndSettle();
          if (!result.ok) {
            if (result.completed) {
              setConfirming(false);
              checkout.onSettleFailure?.(result.error);
              router.refresh();
            } else {
              setError(result.error);
            }
            return;
          }
          setConfirming(false);
          setDone(result.message);
          checkout.onCompleted();
          router.refresh();
        } catch {
          setError("Could not verify the visit or payment. Refresh checkout before retrying.");
        }
        return;
      }
      const res = await markAppointmentCompleteAction(fd);
      if (!res.ok) {
        setError(res.error || GENERIC_FAILURE);
        return;
      }
      setConfirming(false);
      setDone("Appointment marked completed.");
      checkout?.onCompleted();
      router.refresh();
    });
  }

  return (
    <div className={block ? "flex w-full flex-col gap-2" : "flex flex-col gap-2"}>
      {!externalTrigger && <button
        type="button"
        data-testid={testId}
        disabled={pending || !canComplete}
        aria-describedby={!canComplete ? reasonId : undefined}
        {...press}
        title={
          canComplete
            ? "Mark this appointment completed. You will be asked to confirm."
            : "Appointment can be marked completed once it has started."
        }
        className={
          buttonClassName ??
          buttonClasses({ variant: "primary", fullWidth: block })
        }
      >
        {checkout ? "Checkout" : label ?? "Mark completed"}
      </button>}
      {!externalTrigger && !canComplete && (
        <p id={reasonId} data-testid="mark-complete-not-started" className="text-xs text-fg-muted">
          {notStartedHint}
        </p>
      )}
      {hint && <p role="status" className="text-sm text-fg-muted">{hint}</p>}
      {done && (
        <p role="status" className="flex items-center gap-1.5 text-sm font-medium">
          <SuccessCheck />
          {done}
        </p>
      )}
      {error && !confirming && <p role="alert" className="text-sm text-danger-fg">{error}</p>}

      <ConfirmDialog
        open={confirming}
        title={checkout ? ["Checkout", checkout.visitLabel].filter(Boolean).join(" · ") : "Mark appointment completed?"}
        description={checkout?.confirmDescription ?? (checkout?.choices
          ? "Finish the visit to review payment. You’ll confirm the amount before the client is charged."
          : COMPLETE_CONFIRM_MESSAGE)}
        confirmLabel={checkout ? checkout.confirmLabel ?? "Finish visit" : label ?? "Mark completed"}
        busyLabel={checkout?.finishAndSettle ? "Recording…" : checkout ? "Completing…" : "Marking completed…"}
        pending={pending}
        error={confirming ? error : null}
        confirmNote={checkout?.press?.refusal}
        confirmProps={checkout?.press?.buttonProps}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      >
        {confirming && checkout?.choices?.(pending)}
      </ConfirmDialog>
    </div>
  );
}
