import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";

// Constraint: green is only for money the card processor confirmed, never for what the studio recorded.
export function PaymentBadge({ testId, label, tone = "neutral" }: { testId: string; label: string; tone?: StatusTone }) {
  return (
    <span data-testid={testId} className="inline-flex max-w-full align-middle">
      <StatusPill tone={tone}>{tone === "success" ? <SuccessCheck still className="mr-1" /> : null}{label}</StatusPill>
    </span>
  );
}
