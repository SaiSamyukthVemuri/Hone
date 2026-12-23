import { cx } from "@/components/ui/control-base";
import { STATUS_TONE, type StatusTone } from "@/components/ui/status-pill";

// Constraint: green is only for what the card processor confirmed, never for what the studio recorded.
export function PaymentBadge({ testId, label, tone = "neutral" }: { testId: string; label: string; tone?: StatusTone }) {
  return (
    <span data-testid={testId} className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium", STATUS_TONE[tone])}>
      {tone === "success" ? <span aria-hidden="true">✓</span> : null}{label}
    </span>
  );
}
