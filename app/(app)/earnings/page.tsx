import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { totals } from "@/lib/commissions/book";
import { periodLabel } from "@/lib/commissions/periods";
import { currencies, filterQuery, RANGE_LABEL, RANGES, readFilters, sums } from "@/lib/commissions/report";
import { EARNINGS_PATH, money } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { Entries, Section, StatementRows, Totals } from "../financials/commissions/parts";
import { loadOwnPage } from "./load";

export const dynamic = "force-dynamic";
export const metadata = { title: "My earnings" };

export default async function EarningsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { open } = await loadOwnPage(await requirePractitionerWithStudio());
  if (!open) return <EmptyState headingLevel={2} title="Earnings aren't shared with you" description="Your studio's owner decides whether practitioners can see their commission here." />;
  const { source, book, serviceOf } = open;
  const f = readFilters(await searchParams, source.today, { practitioners: [], services: [] });
  const statements = new Map(source.statements.map((s) => [s.id, s]));
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title="My earnings" description="Your commission from visits and payments recorded in Hone. Only you and the studio owner can see this." />
      <SegmentedControl kind="links" label="Dates" as="group" currentIs="true" current={f.range === "custom" ? null : f.range} items={RANGES.filter((r) => r !== "custom").map((r) => ({ key: r, label: RANGE_LABEL[r], href: `${EARNINGS_PATH}${filterQuery(f, { range: r })}` }))} />
      {currencies(source, book).map((currency) => {
        const list = book.entries.filter((e) => e.currency === currency && e.on >= f.period.start && e.on <= f.period.end).reverse();
        const s = sums(list);
        const t = totals(source, book, currency, f.period);
        return (
          <div key={currency} className="flex flex-col gap-8">
            <Section id={`totals-${currency}`} title={periodLabel(f.period)}>
              <Totals label="Your totals" facts={[
                { label: "Commission", value: money(s.commission, currency), strong: true, note: currency.toUpperCase() },
                { label: "Pending", value: money(s.pending, currency), note: "Not finished or not confirmed" },
                { label: "Paid to you", value: money(t.paid, currency), note: "In these dates" },
                { label: "Still to be paid", value: money(t.outstanding, currency), note: t.overpaid ? `${money(t.overpaid, currency)} comes off later pay` : "All dates" },
              ]} />
            </Section>
            <Section id={`entries-${currency}`} title="How it was worked out">
              <Entries own entries={list} currency={currency} serviceOf={serviceOf} statements={statements} />
            </Section>
          </div>
        );
      })}
      <Section id="statements" title="Statements">
        <StatementRows base={`${EARNINGS_PATH}/statements`} statements={[...source.statements].reverse()} />
      </Section>
    </div>
  );
}
