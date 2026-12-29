import { modeBadgeForRow } from "@/lib/payments/payment-status-presenter";

export function AdminModeBadge({
  livemode,
}: {
  livemode: boolean | null | undefined;
}) {
  const badge = modeBadgeForRow(livemode);
  const styles =
    badge === "Live"
      ? "bg-danger-surface text-danger-fg"
      : badge === "Test"
        ? "bg-status-neutral-surface text-fg-muted"
        : "bg-warning-surface text-warning-fg";
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[11px] font-medium uppercase ${styles}`}
    >
      {badge === "Live" ? "live mode" : badge === "Test" ? "test mode" : "unknown mode"}
    </span>
  );
}
