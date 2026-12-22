import {
  isReportingPeriod,
  type ReportingPeriod,
} from "@/lib/booking/reporting-period";
import { loadFinancialsView } from "@/lib/finance/financial-briefing";
import { unpaidBalancesEnabled } from "@/lib/rollouts/unpaid-switch";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { FinancialSpine } from "./financial-spine";

export const dynamic = "force-dynamic";

export const metadata = { title: "Financials" };

export default async function FinancialsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string | string[] }>;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();

  const sp = await searchParams;
  const requested = Array.isArray(sp.period) ? sp.period[0] : sp.period;
  const period: ReportingPeriod = isReportingPeriod(requested) ? requested : "today";

  const view = await loadFinancialsView(practitioner, studio, period);

  if (view.access === "refused") {
    return (
      <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">
        Only the studio owner can see studio financials.
      </section>
    );
  }

  return <FinancialSpine briefing={view.briefing} showOutstanding={unpaidBalancesEnabled()} />;
}
