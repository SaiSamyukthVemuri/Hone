import { Suspense } from "react";

import { AheadFrame } from "@/components/projected-revenue/ahead-card";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { STATEMENT_MONEY_LABELS } from "@/lib/billing/visit-money";
import { AHEAD_WEEKS, type AheadWeek } from "@/lib/booking/reporting-period";
import { loadWeekSoFar } from "@/lib/finance/booked-ahead";
import { loadAheadView, moneyIn, type AheadStudio, type AheadViewer } from "@/lib/finance/booked-ahead-view";

import { AheadInAddress } from "./ahead-in-address";

// Constraint: keep this string here; from a "use client" file a server page gets a reference, not the text.
const WEEK_SEGMENTS = "[&>*]:font-normal max-sm:flex max-sm:w-full max-sm:[&>*]:flex-auto max-sm:[&>*]:px-1 max-sm:[&>*]:text-xs";

const Weeks = ({ week }: { week: AheadWeek }) => (
  <SegmentedControl kind="links" compact className={WEEK_SEGMENTS} label="Week" current={week} currentIs="true" items={(Object.keys(AHEAD_WEEKS) as AheadWeek[]).map((key) => ({ key, label: AHEAD_WEEKS[key], scroll: false, href: `/financials/overview?ahead=${key}` }))} />
);

export const BookedAheadPending = ({ week }: { week: AheadWeek }) => (
  <AheadFrame controls={<Weeks week={week} />}>
    <p role="status" className="min-h-24 text-sm text-fg-muted">Loading booked appointments…</p>
  </AheadFrame>
);

export async function BookedAhead({ studio, viewer, week }: { studio: AheadStudio; viewer: AheadViewer; week: AheadWeek }) {
  const asOf = new Date();
  const view = await loadAheadView(studio, viewer, week, asOf);
  if (view === null) return null;
  return (
    <AheadInAddress
      view={view}
      controls={<Weeks week={week} />}
      foot={week === "this" && view.ok && (
        <Suspense fallback={<p role="status" className="text-sm text-fg-muted">Loading this week so far…</p>}>
          <ThisWeekSoFar studio={studio} currency={view.currency} asOf={asOf} />
        </Suspense>
      )}
    />
  );
}

export async function ThisWeekSoFar({ studio, currency, asOf = new Date() }: { asOf?: Date; studio: Pick<AheadStudio, "id" | "timezone">; currency: PaymentCurrency | null }) {
  const { completed, collected } = await loadWeekSoFar(studio, currency, { viewerIsOwner: true }, asOf);
  const money = currency === null ? (cents: number) => formatMoney(cents, null) : moneyIn(currency);
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 border-t border-line pt-2 text-sm">
      <SoFar label="Completed so far" value={completed && (completed.cents === null ? "No price" : money(completed.cents))}
        note={completed && completed.withoutPrice > 0 && `${completed.withoutPrice} without a price, not in the amount`} />
      {collected?.refunds && <>
        <SoFar label={STATEMENT_MONEY_LABELS.collected} value={money(collected.refunds.paid)} />
        <SoFar label={STATEMENT_MONEY_LABELS.refunded} value={money(collected.refunds.returned)} />
      </>}
      <SoFar label={collected?.refunds ? `${STATEMENT_MONEY_LABELS.net} for this week's visits` : "Collected for this week's visits"} value={collected && money(collected.cents)}
        note={collected && collected.toCheck > 0 && (collected.toCheck === 1 ? "1 payment or refund to check, not in the amount" : `${collected.toCheck} payments or refunds to check, not in the amount`)} />
    </dl>
  );
}

function SoFar({ label, value, note }: { label: string; value: string | null; note?: string | null | false }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="tabular-nums">{value ?? "Not available"}{note && <span className="text-fg-muted">, {note}</span>}</dd>
    </div>
  );
}
