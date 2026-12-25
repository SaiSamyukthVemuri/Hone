"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { loadSampleAction, removeSampleAction, showSampleAction, compareWithStripeAction, type BusinessActionState } from "./business-actions";

const SHOWN = { on: "Sample data on", off: "Sample data off", missing: "No sample data loaded", unreadable: "Sample data not readable" } as const;
export function SampleSwitch({ shown }: { shown: keyof typeof SHOWN }) {
  return (
    <form action={showSampleAction}>
      <input type="hidden" name="sample" value={shown === "off" ? "on" : "off"} />
      <SwitchButton shown={shown} />
    </form>
  );
}
function SwitchButton({ shown }: { shown: keyof typeof SHOWN }) {
  const { pending } = useFormStatus();
  const on = shown === "on";
  return (
      <button type="submit" role="switch" aria-checked={on} aria-busy={pending || undefined} disabled={pending} className={cx("flex min-h-[44px] cursor-pointer items-center gap-2 rounded px-1 uppercase pointer-fine:min-h-5", FOCUS_RING)}>
        <span aria-hidden="true" className={cx("flex h-3.5 w-6 items-center rounded-full border border-fg px-px", on ? "justify-end bg-fg" : "bg-surface")}>
          <span className={cx("size-2.5 rounded-full", on ? "bg-surface" : "bg-fg")} />
        </span>
        {pending ? "Changing the data…" : SHOWN[shown]}
      </button>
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
export const LoadSample = () => (
  <div className="flex flex-wrap items-center gap-3">
    <ActionButton primary action={loadSampleAction} label="Load the sample data" busy="Loading the sample data…" />
    <form action={showSampleAction}><input type="hidden" name="sample" value="off" /><Button type="submit" size="sm" variant="secondary">Keep the real records</Button></form>
  </div>
);
export const RemoveSample = () => <ActionButton action={removeSampleAction} label="Remove the sample data" busy="Removing…" />;
export const CompareWithStripe = () => <ActionButton action={compareWithStripeAction} label="Compare with Stripe" busy="Comparing…" />;
