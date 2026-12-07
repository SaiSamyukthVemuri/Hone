"use client";

import { usePendingGetForm } from "@/components/pending-get-form";
import { cx } from "@/components/ui/control-base";
import { spinnerClasses } from "@/components/ui/spinner";

export function MonthPickerInput({ defaultValue, min, max, className }: { defaultValue: string; min: string; max?: string; className: string }) {
  const pending = usePendingGetForm();
  return (
    <>
    <input
      key={defaultValue}
      autoComplete="off"
      type="month"
      name="month"
      defaultValue={defaultValue}
      min={min}
      max={max}
      className={cx(className, pending && "opacity-60")}
      aria-busy={pending || undefined}
      onChange={(e) => {
        if (e.currentTarget.value) e.currentTarget.form?.requestSubmit();
      }}
    />
    {pending ? <span data-pending-mark="true" aria-hidden="true" className={spinnerClasses("sm")} /> : null}
    </>
  );
}
