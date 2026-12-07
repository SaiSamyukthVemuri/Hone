"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useDialogKeyboard } from "@/components/use-dialog-keyboard";
import { sendPostcareEmailAction } from "./actions";
import {
  PostcareSendFooter,
  PostcareSendOutcomeNotice,
  postcareAutoCloses,
  postcareConfirmAvailable,
  runPostcareSend,
  type PostcareSendOutcome,
} from "./postcare-send-presenter";

type Props = {
  appointmentId: string;
  alreadySentAt: string | null;
  failedAt: string | null;
  sending: boolean;
  sendAttempts: number;
  previewText: string;
  requiresConsultationConfirmation: boolean;
};

export function PostcareSendButton({
  appointmentId,
  alreadySentAt,
  failedAt,
  sending,
  sendAttempts,
  previewText,
  requiresConsultationConfirmation,
}: Props) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const [treatmentPerformed, setTreatmentPerformed] = useState(false);
  const [outcome, setOutcome] = useState<PostcareSendOutcome>({ kind: "idle" });

  useEffect(() => {
    if (!postcareAutoCloses(outcome)) return;
    const handle = window.setTimeout(() => {
      setOpen(false);
      setOutcome({ kind: "idle" });
    }, 1800);
    return () => window.clearTimeout(handle);
  }, [outcome]);

  const isResend = alreadySentAt != null;
  const buttonLabel = isResend ? "Resend postcare" : "Send postcare";
  const canConfirm =
    !pending &&
    postcareConfirmAvailable(outcome) &&
    (!requiresConsultationConfirmation || treatmentPerformed);

  function openModal() {
    setTreatmentPerformed(false);
    setOutcome({ kind: "idle" });
    setOpen(true);
  }
  function closeModal() {
    if (pending) return;
    setOpen(false);
    setOutcome({ kind: "idle" });
  }

  const { panelRef } = useDialogKeyboard<HTMLDivElement>({
    open,
    busy: pending,
    onClose: closeModal,
  });
  function confirm() {
    setOutcome({ kind: "idle" });
    startTransition(async () => {
      const fd = new FormData();
      fd.set("appointment_id", appointmentId);
      fd.set("is_resend", isResend ? "true" : "false");
      if (requiresConsultationConfirmation) {
        fd.set(
          "treatment_performed_during_consultation",
          treatmentPerformed ? "true" : "false",
        );
      }
      setOutcome(
        await runPostcareSend(
          { send: sendPostcareEmailAction, refresh: () => router.refresh() },
          fd,
        ),
      );
    });
  }

  return (
    <>
      <div className="flex flex-col gap-1">
        <button
          type="button"
          onClick={openModal}
          className="rounded-md border border-neutral-300 px-3 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          {buttonLabel}
        </button>
        {alreadySentAt ? (
          <div className="flex flex-col gap-1">
            <p className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                <span aria-hidden>✓</span> Postcare sent
              </span>
              <span className="text-neutral-500">
                {new Date(alreadySentAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
                {sendAttempts > 1 ? ` · ${sendAttempts} attempts` : null}
              </span>
            </p>
            {failedAt ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Last resend failed. Try again.
              </p>
            ) : null}
          </div>
        ) : failedAt ? (
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            Postcare send failed. Try again.
          </p>
        ) : sending ? (
          <p className="text-xs text-neutral-500">Sending…</p>
        ) : (
          <p className="text-xs text-neutral-500">Not sent yet.</p>
        )}
      </div>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Send postcare preview"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div
            ref={panelRef}
            tabIndex={-1}
            className="flex max-h-[85vh] w-full max-w-2xl flex-col gap-4 overflow-hidden rounded-lg border border-neutral-200 bg-white p-6 shadow-xl outline-none dark:border-neutral-800 dark:bg-neutral-950"
          >
            <header className="flex flex-col gap-1">
              <h2 className="text-base font-medium">
                {isResend
                  ? "Resend postcare email"
                  : "Send postcare email"}
              </h2>
              <p className="text-xs text-neutral-500">
                {isResend
                  ? "This will send the postcare email to the client again. Each send is recorded."
                  : "Review the email before sending. It is handed to the email provider immediately."}
              </p>
            </header>
            <pre className="flex-1 overflow-auto whitespace-pre-wrap rounded-md border border-neutral-200 bg-neutral-50 p-4 text-xs leading-relaxed text-neutral-800 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200">
              {previewText}
            </pre>
            {requiresConsultationConfirmation && postcareConfirmAvailable(outcome) && (
              <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
                <input
                  type="checkbox"
                  checked={treatmentPerformed}
                  onChange={(e) => setTreatmentPerformed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 flex-none rounded border-amber-400"
                />
                <span>
                  I performed electrolysis or a test treatment during this
                  consultation.
                </span>
              </label>
            )}
            <PostcareSendOutcomeNotice outcome={outcome} />
            <PostcareSendFooter
              outcome={outcome}
              pending={pending}
              canConfirm={canConfirm}
              isResend={isResend}
              onCancel={closeModal}
              onConfirm={confirm}
            />
          </div>
        </div>
      )}
    </>
  );
}
