import { notFound } from "next/navigation";
import { Suspense } from "react";

import { isDepositId } from "@/lib/billing/deposit";
import { loadDeposit } from "@/lib/billing/deposit-read";
import { depositsEnabled } from "@/lib/billing/deposits-gate";
import { localDateString } from "@/lib/booking/tz";
import { parsePageParam } from "@/lib/finance/statement-paging";
import { resolveStatementMonth, yearMonthOf, type YearMonth } from "@/lib/finance/statement-period";
import { STATEMENTS_OWNER_ONLY } from "@/lib/finance/statement-screen";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { DepositsShell } from "../deposits-screen";
import { BackToDeposits, DepositSkeleton, DepositView } from "./deposit-view";

export const dynamic = "force-dynamic";

export const metadata = { title: "Deposit" };

async function Deposit({ role, studioId, timezone, depositId, page, month }: { role: string; studioId: string; timezone: string; depositId: string; page: number; month: YearMonth }) {
  return <DepositView read={await loadDeposit({ role }, { id: studioId }, depositId)} timezone={timezone} page={page} month={month} depositId={depositId} />;
}

export default async function DepositPage({ params, searchParams }: { params: Promise<{ depositId: string }>; searchParams: Promise<{ page?: string | string[]; month?: string | string[] }> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (!depositsEnabled()) notFound();
  if (practitioner.role !== "owner") {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">{STATEMENTS_OWNER_ONLY}</section>;
  }
  const { depositId } = await params;
  if (!isDepositId(depositId)) notFound();
  const sp = await searchParams;
  const page = parsePageParam(sp.page);
  const { month } = resolveStatementMonth(sp.month, yearMonthOf(localDateString(new Date(), studio.timezone)));
  return (
    <div className="bg-surface min-[1140px]:-mx-[45px]">
      <DepositsShell month={month} title="Deposit">
        <BackToDeposits month={month} />
        <Suspense fallback={<DepositSkeleton />}>
          <Deposit role={practitioner.role} studioId={studio.id} timezone={studio.timezone} depositId={depositId} page={page} month={month} />
        </Suspense>
      </DepositsShell>
    </div>
  );
}
