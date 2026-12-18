import type { ReactNode } from "react";

import { CONTROL_DISABLED, FOCUS_RING, UI_TRANSITION, cx } from "./control-base";
import { SectionLabel } from "./section-label";

export function fieldControlClass(options?: {
  fullWidth?: boolean;
  className?: string;
}): string {
  const { fullWidth = true, className } = options ?? {};
  return cx(
    "block rounded-md border border-line-strong bg-surface text-fg",
    "px-3 py-2 min-h-[44px]",
    "text-base pointer-fine:text-sm",
    "placeholder:text-fg-muted",
    "aria-[invalid=true]:border-danger-solid",
    UI_TRANSITION,
    FOCUS_RING,
    CONTROL_DISABLED,
    fullWidth && "w-full",
    className,
  );
}

type FieldLabelProps = {
  label: ReactNode;
  children: ReactNode;
  required?: boolean;
  hint?: ReactNode;
  className?: string;
};

export function FieldLabel({
  label,
  children,
  required = false,
  hint,
  className,
}: FieldLabelProps) {
  return (
    <label className={cx("flex flex-col gap-1.5", className)}>
      <SectionLabel size="caption">
        {label}
        {required && (
          <>
            <span aria-hidden="true" className="text-fg-muted">
              {" *"}
            </span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </SectionLabel>
      {children}
      {hint && <span className="text-xs text-fg-muted">{hint}</span>}
    </label>
  );
}
