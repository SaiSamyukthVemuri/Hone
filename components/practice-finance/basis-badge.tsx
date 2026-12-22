import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { Basis } from "@/lib/practice-finance/profitability";

const BASIS: Record<Basis, { text: string; tone: StatusTone }> = {
  actual: { text: "Actual", tone: "success" },
  estimate: { text: "Estimate", tone: "warning" },
  assumption: { text: "What-if", tone: "info" },
};

export function BasisBadge({ basis }: { basis: Basis }) {
  return <StatusPill tone={BASIS[basis].tone}>{BASIS[basis].text}</StatusPill>;
}
