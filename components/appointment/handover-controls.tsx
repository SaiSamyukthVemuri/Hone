"use client";

// HON-48 / HON-44 (Sam, 5 Dec 2026): the practitioner's Hand over and Ready for checkout controls.
//
// These gate the BUTTONS only. 0415's commands, reached through handover-actions.ts, are the authority:
// they resolve the actor, re-check assignment, eligibility, availability and conflicts under lock, and write
// the handover log and the owner's notification in the same transaction.
//
// The request key is minted on the server for each render and sent with the form, so a double tap or a
// network retry of the same submission is one handover with one notification.

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { buttonClasses } from "@/components/ui/button";
import { handOverAppointmentAction, markReadyForCheckoutAction } from "@/app/(app)/calendar/handover-actions";

export type HandoverTeammate = { id: string; displayName: string };

export function HandoverForm({
  appointmentId,
  currentPractitionerId,
  teammates,
  requestKey,
}: {
  appointmentId: string;
  currentPractitionerId: string | null;
  teammates: HandoverTeammate[];
  requestKey: string;
}) {
  const router = useRouter();
  const selectId = useId();
  const [target, setTarget] = useState("");
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  if (teammates.length === 0) {
    return (
      <p className="text-xs text-neutral-500" data-testid="handover-no-teammates">
        No other active practitioner offers this service.
      </p>
    );
  }

  function submit() {
    if (!target || pending) return;
    const fd = new FormData();
    fd.set("appointment_id", appointmentId);
    fd.set("target_practitioner_id", target);
    fd.set("expected_practitioner_id", currentPractitionerId ?? "");
    fd.set("request_key", requestKey);
    startTransition(async () => {
      const res = await handOverAppointmentAction(fd);
      setMessage(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error });
      if (res.ok) router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2" data-testid="handover-form">
      <label htmlFor={selectId} className="text-xs text-neutral-600 dark:text-neutral-400">
        Hand over to
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <select
          id={selectId}
          data-testid="handover-target"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          disabled={pending}
          className="min-h-11 min-w-0 flex-[1_1_12rem] rounded-md border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        >
          <option value="">Choose a teammate</option>
          {teammates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.displayName}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="handover-submit"
          onClick={submit}
          disabled={!target || pending}
          className={buttonClasses({ variant: "secondary", size: "sm", className: "min-h-11!" })}
        >
          {pending ? "Handing over…" : "Hand over"}
        </button>
      </div>
      {message && (
        <p role={message.ok ? "status" : "alert"} data-testid="handover-message" className={message.ok ? "text-xs text-green-700 dark:text-green-400" : "text-xs text-red-700 dark:text-red-400"}>
          {message.text}
        </p>
      )}
    </div>
  );
}

export function ReadyForCheckoutButton({ appointmentId }: { appointmentId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit() {
    if (pending) return;
    const fd = new FormData();
    fd.set("appointment_id", appointmentId);
    startTransition(async () => {
      const res = await markReadyForCheckoutAction(fd);
      if (res.ok) {
        setError(null);
        router.refresh();
      } else {
        setError(res.error);
      }
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        data-testid="ready-for-checkout-submit"
        onClick={submit}
        disabled={pending}
        className={buttonClasses({ variant: "primary", size: "sm", className: "min-h-11! self-start" })}
      >
        {pending ? "Marking…" : "Ready for checkout"}
      </button>
      {error && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
