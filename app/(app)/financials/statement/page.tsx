import { isDepositId } from "@/lib/billing/deposit";
import { depositsEnabled } from "@/lib/billing/deposits-gate";
import { type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { localDateString } from "@/lib/booking/tz";
import { formatStatementMoney } from "@/lib/finance/statement-money";
import { quickbooksDateFormat } from "@/lib/finance/quickbooks-export";
import { parsePageParam } from "@/lib/finance/statement-paging";
import { loadStatementView } from "@/lib/finance/statement-read";
import { resolveStatementMonth, yearMonthOf } from "@/lib/finance/statement-period";
import { STATEMENT_MONTH_NOTICE } from "@/lib/finance/statement-copy";
import { timed } from "@/lib/observability/perf-timing";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { loadFinderState } from "../statements/finder-data";
import { StatementsTabs } from "../statements/statements-chrome";
import { DepositsScreen } from "./deposits/deposits-screen";
import { StatementView } from "./statement-view";

export const dynamic = "force-dynamic";

export const metadata = { title: "Money statement" };

export default async function StatementPage({ searchParams }: { searchParams: Promise<{ month?: string | string[]; page?: string | string[]; view?: string | string[]; after?: string | string[] }> }) {
  const { practitioner, studio } = await timed("statements.identity", () => requirePractitionerWithStudio());
  if (practitioner.role !== "owner") {
    return (
      <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">
        Only the studio owner can see the money statement.
      </section>
    );
  }

  const sp = await searchParams;
  const current = yearMonthOf(localDateString(new Date(), studio.timezone));
  const { month, fellBack } = resolveStatementMonth(sp.month, current);
  if (sp.view === "deposits" && depositsEnabled()) {
    return (
      <div className="bg-surface min-[1140px]:-mx-[45px]">
        <DepositsScreen viewer={practitioner} studioId={studio.id} month={month} after={isDepositId(sp.after) ? sp.after : null} />
      </div>
    );
  }
  const notice = fellBack ? STATEMENT_MONTH_NOTICE : null;

  async function readMonth() {
    const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
    const currency: PaymentCurrency | null = jurisdiction.ok ? jurisdiction.jurisdiction.currency : null;
    return { jurisdiction, currency, view: await timed("statements.domain", () => loadStatementView(practitioner, studio, month, currency)) };
  }
  const monthRead = readMonth();
  // Constraint: a failed month read still throws at its own await; this only stops an early unhandled rejection.
  monthRead.catch(() => undefined);
  const finder = await loadFinderState(practitioner, studio);
  const { jurisdiction, currency, view } = await monthRead;
  return (
    <div className="bg-surface min-[1140px]:-mx-[45px]">
      <StatementView
        view={view}
        currency={currency}
        format={(c) => formatStatementMoney(c, currency)}
        maxMonth={current}
        notice={notice}
        page={parsePageParam(sp.page)}
        tabs={<StatementsTabs active="studio" month={month} />}
        studioName={studio.name}
        finder={finder}
        studioId={studio.id}
        quickbooksDateFormat={quickbooksDateFormat(jurisdiction.ok ? jurisdiction.jurisdiction.country : null)}
      />
    </div>
  );
}
