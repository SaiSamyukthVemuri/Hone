import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { totals } from "@/lib/commissions/book";
import { periodLabel } from "@/lib/commissions/periods";
import { currencies, filterQuery, RANGE_LABEL, RANGES, readFilters, sums } from "@/lib/commissions/report";
import { EARNINGS_PATH, money } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { Entries, More, Section, StatementRows, Totals } from "../financials/commissions/parts";
import { loadOwnPage } from "./load";

export const dynamic = "force-dynamic";
export const metadata = { title: "My earnings" };

export default async function EarningsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { open } = await loadOwnPage(await requirePractitionerWithStudio());
  if (!open) return <EmptyState headingLevel={2} title="Earnings aren't shared with you" description="Your studio's owner decides whether practitioners can see their commission here." />;
  const { source, book, serviceOf } = open;
  const f = readFilters(await searchParams, source.today, { practitioners: [], services: [] });
  const all = currencies(source, book);
  const statements = new Map(source.statements.map((s) => [s.id, s]));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="My earnings" description="Only you and the studio owner can see this." />
      <SegmentedControl kind="links" label="Dates" as="group" currentIs="true" current={f.range === "custom" ? null : f.range} items={RANGES.filter((r) => r !== "custom").map((r) => ({ key: r, label: RANGE_LABEL[r], href: `${EARNINGS_PATH}${filterQuery(f, { range: r })}` }))} />
      {all.map((currency) => {
        const list = book.entries.filter((e) => e.currency === currency && e.on >= f.period.start && e.on <= f.period.end).reverse();
        const s = sums(list);
        const t = totals(source, book, currency, f.period);
        return (
          <div key={currency} className="flex flex-col gap-6">
            <Totals label="Your totals" facts={[
              { label: "Earned", value: money(s.commission, currency), strong: true },
              s.pending !== 0 && { label: "Pending", value: money(s.pending, currency) },
              { label: "Paid to you", value: money(t.paid, currency) },
              { label: t.outstanding > 0 && t.outstanding !== s.commission ? "Still to come, all dates" : "Still to come", value: money(t.outstanding, currency) },
              t.overpaid > 0 && { label: "Comes off later pay", value: money(t.overpaid, currency) },
            ]} />
            <Section id={`entries-${currency}`} title={`${periodLabel(f.period)}${all.length > 1 ? `, ${currency.toUpperCase()}` : ""}`}>
              <Entries own entries={list} currency={currency} serviceOf={serviceOf} statements={statements} />
            </Section>
          </div>
        );
      })}
      {source.statements.length > 0 && <More label="Statements"><StatementRows base={`${EARNINGS_PATH}/statements`} statements={[...source.statements].reverse()} /></More>}
    </div>
  );
}
