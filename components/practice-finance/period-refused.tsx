"use client";

import { monthLabel } from "@/lib/practice-finance/format";

import { MonthsLoading, Notice } from "./bits";

export function PeriodRefused({ reason, months, loading = [] }: { reason: "revenue_unavailable" | "partial_month_unsupported"; months: readonly string[]; loading?: readonly string[] }) {
  if (reason === "revenue_unavailable" && months.some((m) => loading.includes(m))) return <MonthsLoading />;
  const list = months.map(monthLabel).join(", ");
  return (
    <Notice tone="warning">
      {reason === "revenue_unavailable"
        ? `Treatment revenue for ${list} isn't available here, so this period can't be totalled. Choose a period in the last 12 months, or refresh to try again.`
        : `Revenue for ${list} can only be shown for the whole month. Choose whole months for this period.`}
    </Notice>
  );
}
