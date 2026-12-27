import { notFound } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isMetricsFounder } from "@/lib/treatment-review/founder-access";
import { weeklySnapshot } from "@/lib/treatment-review/metrics-server";
import { Highlights } from "./highlights";

export const dynamic = "force-dynamic";

export default async function TreatmentMetricsPage() {
  const user = await requirePlatformAdmin();
  if (!isMetricsFounder(user.id)) notFound();

  const snapshot = await weeklySnapshot(process.env.HONE_METRICS_COHORT ?? "", Date.now(), async (ids, start, end) => {
    const admin = createAdminClient();
    const studios = await admin.from("studios").select("id", { count: "exact", head: true }).in("id", ids);
    if (studios.error || studios.count !== ids.length) throw new Error("Incomplete cohort");
    return await admin.from("sessions").select("studio_id, chart_completed_at", { count: "exact" })
      .in("studio_id", ids).is("deleted_at", null).neq("record_status", "void")
      .gte("chart_completed_at", start).lt("chart_completed_at", end).limit(1000);
  }).catch(() => null);

  if (!snapshot) return <p role="alert">Treatment metrics are unavailable. Check the studio list and the two-week data limit.</p>;
  const { from, through, totals } = snapshot;
  return (
    <section className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">Treatment metrics</h1>
      <p>{from} through {through} (UTC) · Selected independent studios</p>
      <Highlights metrics={[
        { id: "charts", label: "Completed charts", value: String(totals.charts) },
        { id: "active", label: "Studios completing charts", value: String(totals.weeklyChartingStudios) },
        { id: "paidActive", label: "Paid studios completing charts", value: String(totals.weeklyPaidChartingStudios) },
        { id: "retention", label: "Studios returning from last week", value: totals.retentionPercent === null
          ? "No prior activity" : totals.retainedStudios + " of " + totals.previousChartingStudios + " (" + totals.retentionPercent + "%)" },
        { id: "paid", label: "Paid studios", value: String(totals.paidStudios) },
        { id: "free", label: "Free studios", value: String(totals.freeStudios) },
        { id: "mrr", label: "Configured monthly revenue", value: "$" + totals.mrrCents.USD / 100 + " USD" },
        { id: "mrrCad", label: "Configured monthly revenue", value: "$" + totals.mrrCents.CAD / 100 + " CAD" },
      ]} />
      <p className="text-sm">Charts count once by latest completion. Reopened charts are excluded until completed again.
        Returning studios completed charts in both seven-day periods.</p>
      <p className="text-sm">Subscription status and recurring amounts are configured manually. These figures do not verify payment collection. Chart editing time is unavailable.</p>
    </section>
  );
}
