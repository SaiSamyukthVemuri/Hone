"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { readClientEmailProblem } from "@/lib/email/client-email-problem";
import MoveAppointmentDialog, { type MoveDialogAppointment } from "./MoveAppointmentDialog";

type Props = {
  appointment: MoveDialogAppointment;
  studioTimezone: string;
  timeFormat: "12h" | "24h";
  className?: string;
  label?: string;
  returnTo?: string;
  onMoved?: () => void;
};

export function MoveAppointmentButton({
  appointment,
  studioTimezone,
  timeFormat,
  className,
  label = "Move appointment",
  returnTo = "",
  onMoved,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [emailed, setEmailed] = useState(true);

  return (
    <>
      <button
        type="button"
        onClick={() => { setNotice(null); setOpen(true); }}
        className={
          className ??
          "min-h-[44px] rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        }
      >
        {label}
      </button>
      {notice && (
        <p className={`mt-2 text-xs ${emailed ? "text-emerald-700 dark:text-emerald-400" : "text-amber-800 dark:text-amber-300"}`} role="status">{notice}</p>
      )}
      <MoveAppointmentDialog
        open={open}
        onClose={() => setOpen(false)}
        appointment={appointment}
        studioTimezone={studioTimezone}
        timeFormat={timeFormat}
        onMoved={(r) => {
          setOpen(false);
          setNotice(r.message);
          const problem = r.notificationStatus === "degraded" ? "unconfirmed" : readClientEmailProblem(r.notificationStatus);
          setEmailed(problem === null);
          // Constraint: a parent that closes on success would take the warning with it, so the visit page shows it.
          if (problem && onMoved) {
            const query = new URLSearchParams(returnTo);
            query.set("client_email", problem);
            router.push(`/calendar/${appointment.id}?${query}`);
            return;
          }
          const url = new URL(window.location.href);
          if (url.searchParams.has("client_email")) {
            url.searchParams.delete("client_email");
            router.replace(`${url.pathname}${url.search}`);
          }
          router.refresh();
          onMoved?.();
        }}
      />
    </>
  );
}
