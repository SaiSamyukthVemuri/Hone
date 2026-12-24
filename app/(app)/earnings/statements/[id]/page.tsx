import Link from "next/link";
import { notFound } from "next/navigation";

import { StatementSheet } from "@/app/(app)/financials/commissions/StatementSheet";
import { EARNINGS_PATH } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { loadOwnPage } from "../../load";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commission statement" };

export default async function OwnStatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { me, studio, open } = await loadOwnPage(await requirePractitionerWithStudio());
  const { id } = await params;
  const s = open?.source.statements.find((x) => x.id === id);
  if (!open || !s) notFound();
  return (
    <div className="flex flex-col gap-6">
      <Link href={EARNINGS_PATH} className="inline-flex min-h-[44px] items-center self-start text-sm font-medium text-fg underline print:hidden">My earnings</Link>
      <StatementSheet own s={s} entries={open.book.entries.filter((e) => e.statement === s.id)} studioName={studio.name} timezone={studio.timezone} person={me.display_name} serviceOf={open.serviceOf} />
    </div>
  );
}
