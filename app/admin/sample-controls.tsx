"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { loadSampleAction, removeSampleAction, showSampleAction, compareWithStripeAction, type BusinessActionState } from "./business-actions";

export function SampleSwitch({ on }: { on: boolean }) {
  return (
    <form action={showSampleAction}>
      <input type="hidden" name="sample" value={on ? "off" : "on"} />
      <button type="submit" role="switch" aria-checked={on} className={cx("flex min-h-[44px] cursor-pointer items-center gap-2 rounded px-1 uppercase pointer-fine:min-h-5", FOCUS_RING)}>
        <span aria-hidden="true" className={cx("flex h-3.5 w-6 items-center rounded-full border border-fg px-px", on ? "justify-end bg-fg" : "bg-surface")}>
          <span className={cx("size-2.5 rounded-full", on ? "bg-surface" : "bg-fg")} />
        </span>
        Sample data {on ? "on" : "off"}
      </button>
    </form>
  );
}

function ActionButton({ action, label, busy, primary }: { action: () => Promise<BusinessActionState>; label: string; busy: string; primary?: boolean }) {
  const [state, run, pending] = useActionState<BusinessActionState>(action, null);
  return (
    <form action={run} className="flex flex-wrap items-center gap-3">
      <Button type="submit" size="sm" variant={primary ? "primary" : "secondary"} pending={pending} busyLabel={busy}>{label}</Button>
      <span role="status" className={cx("text-sm", state && !state.ok && "text-danger-fg")}>{state?.message}</span>
    </form>
  );
}
export const LoadSample = () => <ActionButton primary action={loadSampleAction} label="Load the sample data" busy="Loading…" />;
export const RemoveSample = () => <ActionButton action={removeSampleAction} label="Remove the sample data" busy="Removing…" />;
export const CompareWithStripe = () => <ActionButton action={compareWithStripeAction} label="Compare with Stripe" busy="Comparing…" />;
