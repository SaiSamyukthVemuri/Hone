import { ErrorState } from "@/components/ui/feedback-state";
import { StatusPill } from "@/components/ui/status-pill";
import { LIFECYCLES, type Lifecycle } from "@/lib/admin/lifecycle";
import type { StudioSubscription } from "@/lib/admin/console-reads";

export const LIST = "divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface";

export function LifecycleLabel({ lifecycle }: { lifecycle: Lifecycle }) {
  const { label, tone } = LIFECYCLES[lifecycle.key];
  return lifecycle.key === "active" ? <span>{label}</span> : <StatusPill tone={tone}>{label}</StatusPill>;
}

export function PaymentProblem({ subscription }: { subscription: Pick<StudioSubscription, "status" | "decides"> | null | "unknown" }) {
  if (!subscription || subscription === "unknown" || !subscription.decides) return null;
  if (subscription.status === "past_due") return <StatusPill tone="warning">Payment failed</StatusPill>;
  return subscription.status === "paused" ? <StatusPill tone="danger">Unpaid, new work stopped</StatusPill> : null;
}

export function Unread({ what }: { what: string[] }) {
  return what.length === 0 ? null : <ErrorState title={`Could not read: ${what.join(", ")}`} description="These facts show as unknown. Reload the page to try again." />;
}
