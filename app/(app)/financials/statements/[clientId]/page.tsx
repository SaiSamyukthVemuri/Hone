import type { ReceiptPeriodParams } from "@/lib/billing/receipt-period";
import { renderOwnerReceipts } from "@/components/payment/owner-card-receipts";
import { loadOwnerVisitReceiptLinks } from "@/lib/billing/owner-visit-receipt-links";
import { formatStatementMoney } from "@/lib/finance/statement-money";
import { localDateString } from "@/lib/booking/tz";
import { loadOwnerClientStatement } from "@/lib/finance/owner-client-statement";
import { STATEMENT_MONTH_NOTICE } from "@/lib/finance/statement-copy";
import { monthRange, resolveStatementMonth, yearMonthOf } from "@/lib/finance/statement-period";
import { STATEMENTS_OWNER_ONLY, STATEMENT_READ_UNAVAILABLE, clientsListHref } from "@/lib/finance/statement-screen";
import { timed } from "@/lib/observability/perf-timing";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { ClientStatementView } from "../client-statement-view";
import { loadFinderState } from "../finder-data";
import { StatementsTabs } from "../statements-chrome";

export const dynamic = "force-dynamic";

export const metadata = { title: "Client statement" };

export default async function ClientStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ clientId: string }>;
  searchParams: Promise<{ month?: string | string[]; view?: string | string[] } & ReceiptPeriodParams>;
}) {
  const { practitioner, studio } = await timed("statements.identity", () => requirePractitionerWithStudio());
  if (practitioner.role !== "owner") {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">{STATEMENTS_OWNER_ONLY}</section>;
  }

  const { clientId } = await params;
  const sp = await searchParams;
  const now = new Date();
  const result = await timed("statements.domain", () => loadOwnerClientStatement({ practitioner, studio, clientId, monthParam: sp.month, viewParam: sp.view, now }));
  if (!result.ok) {
    const { month } = resolveStatementMonth(sp.month, yearMonthOf(localDateString(now, studio.timezone)));
    return (
      <section className="space-y-3 rounded-lg border border-line p-6 text-sm text-fg" role="alert">
        <p>{STATEMENT_READ_UNAVAILABLE[result.reason] ?? STATEMENT_READ_UNAVAILABLE.read_failed}</p>
        <a href={clientsListHref(month)} className="underline">Back to Clients</a>
      </section>
    );
  }
  const { month, view, currency } = result;
  const [finder, receipts, receiptLinks] = await Promise.all([
    loadFinderState(practitioner, studio),
    renderOwnerReceipts({
      viewer: practitioner,
      studioId: studio.id,
      clientId: result.document.client.id,
      studioTimezone: studio.timezone,
      params: sp,
      filterAction: `/financials/statements/${encodeURIComponent(result.document.client.id)}`,
      navigation: { month, view },
    }),
    loadOwnerVisitReceiptLinks({
      viewer: practitioner,
      studioId: studio.id,
      clientId: result.document.client.id,
      studioTimezone: studio.timezone,
      appointmentIds: [...result.document.visits, ...result.document.feeItems].map((item) => item.appointmentId),
    }),
  ]);

  return (
    <ClientStatementView
      document={result.document}
      month={month}
      monthLabel={monthRange(month).label}
      maxMonth={result.currentMonth}
      view={view}
      notice={result.fellBack ? STATEMENT_MONTH_NOTICE : null}
      offDocumentWithMoney={result.offDocumentWithMoney}
      format={(c) => formatStatementMoney(c, currency)}
      tabs={<StatementsTabs active="clients" month={month} />}
      finder={finder}
      studioName={studio.name}
      receipts={receipts}
      receiptLinks={receiptLinks}
    />
  );
}
