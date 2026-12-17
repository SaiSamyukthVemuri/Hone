"use client";

import { useFormStatus } from "react-dom";
import { cx } from "@/components/ui/control-base";

const ROW =
  "flex w-full cursor-pointer items-center rounded-md px-3 py-2 text-left";

const PRESS =
  "active:bg-neutral-200 dark:active:bg-neutral-800 hone-transition-press";

const IDLE = "hover:bg-neutral-100 dark:hover:bg-neutral-900";

const BUSY =
  "bg-neutral-100 text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400";

export function SignOutMenuItem({
  formId,
  minHeight,
  busy = false,
}: {
  formId: string;
  minHeight: string;
  busy?: boolean;
}) {
  const { pending } = useFormStatus();

  const inFlight = pending || busy;
  return (
    <button
      type="submit"
      form={formId}
      disabled={inFlight}
      aria-busy={inFlight || undefined}
      data-signout-pending={inFlight ? "true" : undefined}
      className={cx(ROW, minHeight, PRESS, inFlight ? BUSY : IDLE)}
    >

      {inFlight ? "Signing out…" : "Sign out"}
    </button>
  );
}
