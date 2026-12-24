"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClasses, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import EditAppointmentDialog from "./EditAppointmentDialog";

type Props = {
  appointmentId: string;
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  onSaved?: () => void;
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
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <>
      <button
        type="button"
        onClick={() => { setNotice(null); setOpen(true); }}
        className={buttonClasses({ variant, size, className })}
        data-testid="edit-appointment-open"
      >
        {label}
      </button>
      {notice && (
        <p className="text-xs text-fg-muted" role="status" data-testid="edit-appointment-notice">{notice}</p>
      )}
      <EditAppointmentDialog
        open={open}
        appointmentId={appointmentId}
        showPrices={showPrices}
        onClose={() => setOpen(false)}
        onSaved={(r) => {
          setOpen(false);
          setNotice(r.message);
          router.refresh();
          onSaved?.();
        }}
      />
    </>
  );
}
