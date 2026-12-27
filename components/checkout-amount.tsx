import type { ReactNode } from "react";

import { cx } from "@/components/ui/control-base";
import { DATA_TEXT, type DataTone } from "@/components/ui/data-tone";

export function CheckoutAmount({ label, value, note, tone, className, "data-testid": testId }: { label: ReactNode; value: string | null; note?: ReactNode; tone?: DataTone; className?: string; "data-testid"?: string }) {
  return (
    <div data-testid={testId} className={cx("flex min-w-0 flex-col gap-0.5", className)}>
      <span className="text-xs font-medium text-fg-muted">{label}</span>
      {value === null
        ? <span className="text-base font-medium text-fg-muted">Not available</span>
        : <span className={cx("text-2xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]", tone && DATA_TEXT[tone])}>{value}</span>}
      {note ? <span className="text-xs text-fg-muted">{note}</span> : null}
    </div>
  );
}
