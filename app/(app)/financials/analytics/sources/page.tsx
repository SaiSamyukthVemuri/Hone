import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { formatExact } from "@/lib/business-analytics/money-format";
import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { STATEMENTS_OWNER_ONLY } from "@/lib/finance/statement-screen";
import { timed } from "@/lib/observability/perf-timing";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { OverviewInvalidPeriod } from "../overview-screen";
import { SourcesScreen } from "../sources-screen";

export const dynamic = "force-dynamic";

export const metadata = { title: "Analytics: Sources" };

export default async function AnalyticsSourcesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { practitioner, studio } = await timed("analytics.identity", () => requirePractitionerWithStudio());
  if (practitioner.role !== "owner") {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">{STATEMENTS_OWNER_ONLY}</section>;
  }

  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  const currency: PaymentCurrency | null = jurisdiction.ok ? jurisdiction.jurisdiction.currency : null;

  const raw = await searchParams;
  const read = await timed("analytics.domain", () => loadOverview(practitioner, studio, currency, raw, { strict: false, names: false, sources: true }, new Date()));
  if (read.access !== "granted") return null;
  if (!read.ok && read.reason === "period_invalid") return <OverviewInvalidPeriod params={read.params} notices={read.notices} practitionerOptions={read.practitionerOptions} />;
  if (!read.ok) {
    return (
      <section className="space-y-2 rounded-lg border border-line bg-surface p-6 text-sm text-fg" role="alert">
        <h1 className="text-2xl font-semibold tracking-tight">Analytics</h1>
        <p>Analytics could not be read right now. Nothing is shown rather than a partial figure. Try again in a moment.</p>
      </section>
    );
  }
  return <div className="space-y-6">
    <SourcesScreen view={read.view} params={read.params} notices={read.notices} practitionerOptions={read.practitionerOptions} format={formatExact} />
    <PendingLink href="/financials/analytics/review" prefetch={false} className={buttonClasses({ className: "inline-flex items-center" })}>
      Monthly review
    </PendingLink>
  </div>;
}
