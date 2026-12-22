import { notFound } from "next/navigation";

import { localDateString } from "@/lib/booking/tz";
import { reimbursementReceiptEnabled } from "@/lib/finance/reimbursement-receipt-gate";
import { loadReimbursementReceipt } from "@/lib/finance/reimbursement-receipt-read";
import { STATEMENTS_OWNER_ONLY } from "@/lib/finance/statement-screen";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { ReimbursementScreen } from "../../reimbursement-screen";

export const dynamic = "force-dynamic";

export const metadata = { title: "Itemized treatment receipt" };

export default async function ReimbursementReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ clientId: string }>;
  searchParams: Promise<{ from?: string | string[]; to?: string | string[] }>;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (!reimbursementReceiptEnabled()) notFound();
  if (practitioner.role !== "owner") {
    return <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">{STATEMENTS_OWNER_ONLY}</section>;
  }
  const { clientId } = await params;
  const { from, to } = await searchParams;
  const now = new Date();
  const result = await loadReimbursementReceipt({ practitioner, studio, clientId, from, to, now });
  return <ReimbursementScreen clientId={clientId} today={localDateString(now, studio.timezone)} from={from} to={to} result={result} />;
}
