"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MarkAppointmentCompleteControl } from "@/components/appointment/mark-complete-control";
import { markAppointmentNoShowAction } from "./actions";

export type AppointmentLifecycleActionsProps = {
  appointmentId: string;
  status: "confirmed" | "completed" | "cancelled" | "no_show";
  startsAt: string;
  endsAt: string;
  canComplete: boolean;
};

const NO_SHOW_CONFIRM_MESSAGE =
  "Mark this client as a no-show? This records that the appointment was missed and cannot be undone from this screen.";

const GENERIC_FAILURE = "Something went wrong. Please refresh and try again.";

export function AppointmentLifecycleActions({
  appointmentId,
  status,
  startsAt,
  endsAt,
  canComplete,
}: AppointmentLifecycleActionsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const endsAtMs = new Date(endsAt).getTime();

  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(endsAtMs)) return;
    const remaining = endsAtMs - Date.now();
    if (remaining <= 0) return;
    const t = window.setTimeout(() => setNowTick(Date.now()), remaining + 250);
    return () => window.clearTimeout(t);
  }, [endsAtMs]);

  if (status !== "confirmed") return null;

  const hasEnded = Number.isFinite(endsAtMs) && endsAtMs <= nowTick;

  function runNoShow() {
    setError(null);
    setHint(null);
    setConfirming(true);
  }

  function handleCancel() {
    if (pending) return;
    setConfirming(false);
    setError(null);
    setHint("Cancelled, no change made.");
    window.setTimeout(() => setHint(null), 2000);
  }

  function handleConfirm() {
    if (pending) return;
    setError(null);
    const fd = new FormData();
    fd.set("appointment_id", appointmentId);
    startTransition(async () => {
      const res = await markAppointmentNoShowAction(fd);
      if (!res.ok) {
        setError(res.error || GENERIC_FAILURE);
        return;
      }
      setConfirming(false);
      setHint("Marked no-show");
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-2">
        {}
        {canComplete ? (
          <MarkAppointmentCompleteControl
            appointmentId={appointmentId}
            startsAt={startsAt}
            notStartedHint="Available once the appointment has started."
          />
        ) : (
          <span className="self-center text-xs text-neutral-500" data-testid="completion-not-assigned">
            Only the assigned practitioner or the studio owner can mark this appointment completed.
          </span>
        )}
        <button
          type="button"
          disabled={pending || !hasEnded}
          onClick={runNoShow}
          title={
            hasEnded
              ? "Mark this appointment as no-show. You will be asked to confirm."
              : "Available after the appointment end time."
          }
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Mark no-show
        </button>
      </div>
      {hint && <p className="text-xs text-green-600 dark:text-green-400">{hint}</p>}
      {error && !confirming && <p className="text-xs text-red-700">{error}</p>}

      {}
      <ConfirmDialog
        open={confirming}
        title="Mark client as no-show?"
        description={NO_SHOW_CONFIRM_MESSAGE}
        confirmLabel="Mark no-show"
        busyLabel="Marking no-show…"
        tone="danger"
        pending={pending}
        error={confirming ? error : null}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    </div>
  );
}
