import { Suspense } from "react";

import {
  isReportingPeriod,
  readAheadWeek,
  type ReportingPeriod,
} from "@/lib/booking/reporting-period";
import { loadFinancialsView } from "@/lib/finance/financial-briefing";
import { unpaidBalancesEnabled } from "@/lib/rollouts/unpaid-switch";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { BookedAhead, BookedAheadPending } from "./booked-ahead";
import { FinancialSpine } from "./financial-spine";
import { PracticeFigures, PracticeFiguresPending } from "./practice-figures";

export const dynamic = "force-dynamic";

export const metadata = { title: "Financials" };

export default async function FinancialsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string | string[]; ahead?: string | string[]; unpaid?: string | string[] }>;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();

  const sp = await searchParams;
  const requested = Array.isArray(sp.period) ? sp.period[0] : sp.period;
  const period: ReportingPeriod = isReportingPeriod(requested) ? requested : "today";
  const week = readAheadWeek(sp.ahead);

  const view = await loadFinancialsView(practitioner, studio, period);

  if (view.access === "refused") {
    return (
      <section className="rounded-xl border border-line bg-surface-sunken p-6 text-sm text-fg">
        Only the studio owner can see studio financials.
      </section>
    );
  }

  return (
    <FinancialSpine
      briefing={view.briefing}
      showOutstanding={unpaidBalancesEnabled()}
      week={week}
      ahead={
        <Suspense key={week} fallback={<BookedAheadPending week={week} period={period} />}>
          <BookedAhead studio={studio} viewerIsOwner={practitioner.role === "owner"} week={week} period={period} />
        </Suspense>
      }
    >
      <Suspense key={period} fallback={<PracticeFiguresPending />}>
        <PracticeFigures
          studio={{ id: studio.id, timezone: studio.timezone }}
          viewerIsOwner={practitioner.role === "owner"}
          period={period}
          owedAll={sp.unpaid === "all"}
        />
      </Suspense>
    </FinancialSpine>
  );
}
