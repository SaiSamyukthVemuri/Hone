"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClasses, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import EditAppointmentDialog from "./EditAppointmentDialog";
import type { EditAppointmentResult } from "./edit-appointment-actions";

type Saved = Extract<EditAppointmentResult, { ok: true }>;

type Props = {
  appointmentId: string;
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  onSaved?: (r: Saved) => void;
  showPrices?: boolean;
};

export function EditAppointmentButton({
  appointmentId,
  label = "Edit appointment",
  variant = "secondary",
  size = "md",
  className,
  onSaved,
  showPrices = false,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);

  return (
    <>
      <button
        type="button"
        onClick={() => { setSaved(null); setOpen(true); }}
        className={buttonClasses({ variant, size, className })}
        data-testid="edit-appointment-open"
      >
        {label}
      </button>
      {saved && (
        <p className="text-xs text-fg-muted" role="status" data-testid="edit-appointment-notice">{saved.message}</p>
      )}
      {saved?.reminderNotice && (
        <p className="text-xs text-amber-800 dark:text-amber-300" role="status" data-testid="edit-appointment-reminder-notice">{saved.reminderNotice}</p>
      )}
      <EditAppointmentDialog
        open={open}
        appointmentId={appointmentId}
        showPrices={showPrices}
        onClose={() => setOpen(false)}
        onSaved={(r) => {
          setOpen(false);
          setSaved(r);
          router.refresh();
          onSaved?.(r);
        }}
      />
    </>
  );
}
