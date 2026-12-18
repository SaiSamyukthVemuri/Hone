import { PracticeSnapshot } from "@/app/(app)/dashboard/practice-snapshot";
import { isReportingPeriod, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { getPracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";
import { loadStaffManagedClinicChecked, STAFF_MANAGED_UNKNOWN } from "@/lib/dashboard/staff-managed";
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
    <div className="flex flex-col gap-4">
      {staffManaged === STAFF_MANAGED_UNKNOWN && (
        <p
          role="status"
          data-testid="staff-managed-unknown"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
        >
          Could not read your client cancel and reschedule settings just now.
          Figures below use the standard view and may include items (such as
          late cancellations) that your settings would hide.
        </p>
      )}
      <PracticeSnapshot
        metrics={metrics}
        livemode={inferStripeLivemode()}
        periodHref={periodHref}
        staffManaged={staffManaged === true}
      />
    </div>
  );
}
