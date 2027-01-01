"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import MoveAppointmentDialog, { type MoveDialogAppointment } from "./MoveAppointmentDialog";

export type MoveNotice = { message: string; reminderNotice: string | null };

type Props = {
  appointment: MoveDialogAppointment;
  studioTimezone: string;
  timeFormat: "12h" | "24h";
  className?: string;
  label?: string;
  onMoved?: (moved: MoveNotice) => void;
};

export function MoveAppointmentButton({
  appointment,
  studioTimezone,
  timeFormat,
  className,
  label = "Move appointment",
  onMoved,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reminderNotice, setReminderNotice] = useState<string | null>(null);

  return (
    <>
      <button
        type="button"
        onClick={() => { setNotice(null); setReminderNotice(null); setOpen(true); }}
        className={
          className ??
          "min-h-[44px] rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        }
      >
        {label}
      </button>
      {notice && (
        <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400" role="status">{notice}</p>
      )}
      {reminderNotice && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-400" role="status">{reminderNotice}</p>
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
          setReminderNotice(r.reminderNotice);
          router.refresh();
          onMoved?.(r);
        }}
      />
    </>
  );
}
