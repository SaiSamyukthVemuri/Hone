import Link from "next/link";
import { notFound } from "next/navigation";

import { formatLocalDateLabel } from "@/lib/booking/tz";
import { periodLabel } from "@/lib/commissions/periods";
import { csvLink } from "@/lib/commissions/report";
import { COMMISSIONS_PATH, money, PAID_BY_LABEL } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { MarkPaid, RemovePayment } from "../../forms";
import { loadOwnerPage } from "../../load";
import { OwnerOnly } from "../../parts";
import { StatementSheet } from "../../StatementSheet";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commission statement" };

export default async function StatementPage({ params }: { params: Promise<{ id: string }> }) {
  const page = await loadOwnerPage(await requirePractitionerWithStudio());
  if (!page) return <OwnerOnly />;
  const { studio, source, book, names, serviceOf } = page;
  const { id } = await params;
  const s = source.statements.find((x) => x.id === id);
  if (!s) notFound();
  const entries = book.entries.filter((e) => e.statement === s.id);
  const mine = new Set(entries.map((e) => e.key));
  const later = book.entries.filter((e) => e.statement !== s.id && e.practitioner === s.practitioner_id && e.currency === s.currency && e.kind === "correction" && mine.has(e.key));
  const held = new Set(entries.filter((e) => e.visit && book.held.has(e.visit)).map((e) => e.visit)).size;

  return (
    <div className="flex flex-col gap-6">
      <Link href={`${COMMISSIONS_PATH}/${s.practitioner_id}`} className="inline-flex min-h-[44px] items-center self-start text-sm font-medium text-fg underline print:hidden">Back to {names.get(s.practitioner_id) ?? "the practitioner"}</Link>
      <StatementSheet s={s} entries={entries} studioName={studio.name} timezone={studio.timezone} person={names.get(s.practitioner_id) ?? "Former practitioner"} serviceOf={serviceOf} csvHref={csvLink(`${COMMISSIONS_PATH}/statements/${s.id}`, "", studio.id)} />
      {s.payment ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-fg print:hidden">
          <p>You marked {money(s.payment.amount_cents, s.currency)} as paid on {formatLocalDateLabel(s.payment.paid_on)}, {PAID_BY_LABEL[s.payment.method].toLowerCase()}.</p>
          <RemovePayment payment={s.payment.id} />
        </div>
      ) : s.due_cents > 0 ? <MarkPaid key={s.id} statement={s.id} name={names.get(s.practitioner_id) ?? "Former practitioner"} label={periodLabel({ start: s.period_start, end: s.period_end })} today={source.today} amount={money(s.due_cents, s.currency)} />
        : <p className="text-sm text-fg-muted print:hidden">{s.due_cents < 0 ? "Nothing to pay. This amount comes off the next statement." : "Nothing to pay on this statement."}</p>}
      {later.length > 0 && (
        <div className="rounded-lg border border-line bg-surface p-4 text-sm text-fg print:hidden">
          <p className="font-medium">Changed since this was final</p>
          <p className="text-fg-muted">{later.length} {later.length === 1 ? "correction" : "corrections"}, {money(later.reduce((n, e) => n + e.amount, 0), s.currency)} in total. This statement stays as it was, and the difference goes into a later one.</p>
        </div>
      )}
      {held > 0 && <p className="text-sm text-warning-fg print:hidden">{held} {held === 1 ? "visit" : "visits"} in this statement changed and need an answer. <Link href={`${COMMISSIONS_PATH}/review`} className="underline">Review visits</Link></p>}
      <p className="sr-only">{periodLabel({ start: s.period_start, end: s.period_end })}</p>
    </div>
  );
}
