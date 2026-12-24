import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { StudioSubscription } from "@/lib/admin/console-reads";
import { stripePage } from "@/lib/admin/renewals";

const STATUS: Record<StudioSubscription["status"], { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "success" },
  canceling: { label: "Ending", tone: "warning" },
  past_due: { label: "Payment failed", tone: "warning" },
  paused: { label: "Unpaid, new work stopped", tone: "danger" },
  canceled: { label: "Canceled", tone: "neutral" },
};

export function SubscriptionStatus({ status }: { status: StudioSubscription["status"] }) {
  return status === "active" ? <span>{STATUS.active.label}</span> : <StatusPill tone={STATUS[status].tone}>{STATUS[status].label}</StatusPill>;
}

/** The one date that matters now. `renewsAt` is undefined when Stripe was not read. */
export function NextDate({ subscription: s, renewsAt }: { subscription: StudioSubscription; renewsAt: string | null | undefined }) {
  if (s.canceledAt) return <>Canceled <FormattedDateTime iso={s.canceledAt} format="date" /></>;
  if (s.unpaidSince) return <>Unpaid since <FormattedDateTime iso={s.unpaidSince} format="date" /></>;
  if (s.cancelAt) return <>Ends <FormattedDateTime iso={s.cancelAt} format="date" /></>;
  return renewsAt ? <>Renews <FormattedDateTime iso={renewsAt} format="date" /></> : <>Renewal date unknown</>;
}

export function StripeLink({ live, kind, id, children }: { live: boolean; kind: Parameters<typeof stripePage>[1]; id: string; children: React.ReactNode }) {
  return <a href={stripePage(live, kind, id)} target="_blank" rel="noreferrer" className={buttonClasses({ size: "sm", className: "relative z-10" })}>{children}</a>;
}
