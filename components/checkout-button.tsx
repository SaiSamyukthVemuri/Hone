"use client";

import { prefetchCheckoutControls } from "@/components/load-checkout-controls";
import { useState } from "react";
import { CompletedVisitCheckout } from "@/components/completed-visit-checkout";
import { buttonClasses } from "@/components/ui/button";

export function CheckoutButton({
  appointmentId,
  status,
  variant = "primary",
  label = "Checkout",
  className,
}: {
  appointmentId: string;
  status: string | null;
  variant?: "primary" | "compact";
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (status !== "completed") return null;

  const cls =
    className ??
    buttonClasses({ variant: variant === "compact" ? "secondary" : "primary" });

  return (
    <>
      <button
        type="button"
        data-testid="checkout-button"
        onMouseEnter={prefetchCheckoutControls}
        onFocus={prefetchCheckoutControls}
        onTouchStart={prefetchCheckoutControls}
        onClick={() => setOpen(true)}
        className={cls}
      >
        {label}
      </button>
      {open && <CompletedVisitCheckout appointmentId={appointmentId} onClose={() => setOpen(false)} />}
    </>
  );
}
