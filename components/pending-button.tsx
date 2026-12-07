"use client";

import { useFormStatus } from "react-dom";

import { usePendingGetForm } from "@/components/pending-get-form";
import { Button, type ButtonProps } from "@/components/ui/button";

export type PendingButtonProps = Omit<ButtonProps, "pending" | "type"> & {
  busyLabel?: string;
  pending?: boolean;
};

export function PendingButton({ busyLabel, disabled, pending: handlerPending, ...rest }: PendingButtonProps) {
  const { pending: actionPending } = useFormStatus();
  const getFormPending = usePendingGetForm();
  const pending = Boolean(handlerPending) || actionPending || getFormPending;
  return (
    <Button
      {...rest}
      type="submit"
      pending={pending}
      busyLabel={busyLabel}
      disabled={disabled}
    />
  );
}
