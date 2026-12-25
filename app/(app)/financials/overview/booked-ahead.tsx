import { Suspense } from "react";

import { AHEAD_WEEK_SEGMENTS, AheadFrame } from "@/components/projected-revenue/ahead-card";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { AHEAD_WEEKS, type AheadWeek } from "@/lib/booking/reporting-period";
import { loadWeekSoFar } from "@/lib/finance/booked-ahead";
import { loadAheadView, moneyIn, type AheadStudio, type AheadViewer } from "@/lib/finance/booked-ahead-view";

import { AheadInAddress } from "./ahead-in-address";

const Weeks = ({ week }: { week: AheadWeek }) => (
  <SegmentedControl kind="links" compact className={AHEAD_WEEK_SEGMENTS} label="Week" current={week} currentIs="true" items={(Object.keys(AHEAD_WEEKS) as AheadWeek[]).map((key) => ({ key, label: AHEAD_WEEKS[key], scroll: false, href: `/financials/overview?ahead=${key}` }))} />
);

export const BookedAheadPending = ({ week }: { week: AheadWeek }) => (
  <AheadFrame controls={<Weeks week={week} />}>
    <p role="status" className="min-h-24 text-sm text-fg-muted">Loading booked appointments…</p>
  </AheadFrame>
);

export async function BookedAhead({ studio, viewer, week }: { studio: AheadStudio; viewer: AheadViewer; week: AheadWeek }) {
  const view = await loadAheadView(studio, viewer, week);
  if (view === null) return null;
  return (
    <AheadInAddress
      view={view}
      controls={<Weeks week={week} />}
      foot={week === "this" && view.ok && (
        <Suspense fallback={<p role="status" className="text-sm text-fg-muted">Loading this week so far…</p>}>
          <ThisWeekSoFar studio={studio} currency={view.currency} />
        </Suspense>
      )}
    />
  );
}

export async function ThisWeekSoFar({ studio, currency }: { studio: Pick<AheadStudio, "id" | "timezone">; currency: PaymentCurrency | null }) {
  const { completed, collected } = await loadWeekSoFar(studio, currency, { viewerIsOwner: true });
  const money = moneyIn(currency);
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 border-t border-line pt-2 text-sm">
      <SoFar label="Completed so far" value={completed && (completed.cents === null ? "No price" : money(completed.cents))}
        note={completed && completed.withoutPrice > 0 && `${completed.withoutPrice} without a price, not in the amount`} />
      <SoFar label="Collected for this week's visits" value={collected && money(collected.cents)}
        note={collected && collected.toCheck > 0 && (collected.toCheck === 1 ? "1 payment to check, not in the amount" : `${collected.toCheck} payments to check, not in the amount`)} />
    </dl>
  );
}

function SoFar({ label, value, note }: { label: string; value: string | null; note: string | null | false }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="tabular-nums">{value ?? "Not available"}{note && <span className="text-fg-muted">, {note}</span>}</dd>
    </div>
  );
}
