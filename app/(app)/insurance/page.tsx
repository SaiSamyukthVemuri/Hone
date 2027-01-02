import Link from "next/link";
import { notFound } from "next/navigation";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { formatLocalDateLabel, formatTimeForStudio, resolveTimeFormat, todayInTz } from "@/lib/booking/tz";
import { InsuranceNav } from "@/components/insurance/nav";
import { insuranceAccess, loadVisits } from "@/lib/insurance/server";
import { addDays, needsAttention, type Step } from "@/lib/insurance/status";
import { INSURANCE_PATH } from "@/lib/insurance/words";
import { loadClientNames } from "@/lib/insurance/names";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { VisitList } from "./VisitList";

export const dynamic = "force-dynamic";
export const metadata = { title: "Insurance" };

const STEP: Record<Step, string> = { coverage: "Fix coverage", check: "Check insurance", approval: "See approval", document: "Add document", none: "" };

export default async function InsuranceVisitsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { studio } = await requirePractitionerWithStudio();
  const access = await insuranceAccess(studio.id);
  if (!access.enabled) notFound();
  const all = (await searchParams).show === "all";
  const today = todayInTz(studio.timezone);
  const upcoming = (await loadVisits(studio.id, { from: today, to: addDays(today, 30) })).filter((v) => v.status === "confirmed");
  const shown = all ? upcoming : upcoming.filter((v) => needsAttention(v.state));
  const names = await loadClientNames(studio.id, shown.map((v) => v.client_id));
  const format = resolveTimeFormat(studio);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Insurance" description={shown.length === 0 ? undefined : all ? "Insured visits in the next 30 days." : `${shown.length} ${shown.length === 1 ? "visit needs" : "visits need"} a look in the next 30 days.`}
        action={<Link className="inline-flex min-h-[44px] items-center text-sm underline underline-offset-2" href={all ? INSURANCE_PATH : `${INSURANCE_PATH}?show=all`}>{all ? "Only what needs a look" : "All insured visits"}</Link>} />
      {access.role === "owner" && <InsuranceNav now="" />}
      {shown.length === 0 ? <EmptyState title={all ? "No insured visits in the next 30 days" : "Nothing needs a look"} description={all ? "Add insurance on a client's profile and their visits show here." : "Every insured visit in the next 30 days is ready."} />
        : <VisitList rows={shown.map((v) => ({
            id: v.id, caseId: v.case?.id ?? null, client: names.get(v.client_id) ?? "Client", when: `${formatLocalDateLabel(v.on)}, ${formatTimeForStudio(new Date(v.at), studio.timezone, format)}`, payer: v.case?.payer ?? null, state: v.state, href: `/clients/${v.client_id}?tab=insurance`, step: STEP[v.state.step],
          }))} />}
    </div>
  );
}
