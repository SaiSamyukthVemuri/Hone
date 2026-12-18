import { PracticeSnapshot } from "@/app/(app)/dashboard/practice-snapshot";
import { isReportingPeriod, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { getPracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";
import { loadStaffManagedClinicChecked } from "@/lib/dashboard/staff-managed";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export const metadata = { title: "Practice snapshot" };

const PRACTICE_SNAPSHOT_PATH = "/financials/snapshot";
const OWNER_ONLY = "Only the studio owner can see the practice snapshot.";

function periodHref(period: ReportingPeriod): string {
  return period === "week" ? PRACTICE_SNAPSHOT_PATH : `${PRACTICE_SNAPSHOT_PATH}?period=${period}`;
}

export default async function PracticeSnapshotPage({ searchParams }: { searchParams: Promise<{ period?: string | string[] }> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">{OWNER_ONLY}</section>;
  }
  const sp = await searchParams;
  const raw = Array.isArray(sp.period) ? sp.period[0] : sp.period;
  const period: ReportingPeriod = isReportingPeriod(raw) ? raw : "week";
  const supabase = await createClient();
  const [metrics, staffManaged] = await Promise.all([
    getPracticeDashboardMetrics(studio.id, studio.timezone, period, { viewerIsOwner: true }),
    loadStaffManagedClinicChecked(supabase, studio.id),
  ]);
  return (
    <PracticeSnapshot
      metrics={metrics}
      livemode={inferStripeLivemode()}
      periodHref={periodHref}
      staffManaged={staffManaged === true}
    />
  );
}
