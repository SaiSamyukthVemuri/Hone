import { BALANCE_OWING_LABEL, PART_PAID_LABEL, PAYMENT_NOT_CONFIRMED_LABEL } from "@/lib/billing/part-paid";
import { formatReceiptAmount } from "@/lib/billing/receipt-document";
import { listPortalPartPaidVisits, type PortalPartPaidVisit } from "@/lib/portal/part-paid";

type Props = { studioId: string; clientId: string; timezone: string };

function amountRows({ money, currency }: PortalPartPaidVisit): Array<{ label: string; value: string }> {
  if (!money) return [];
  const amount = (cents: number) => formatReceiptAmount(cents, currency);
  return [
    { label: "Total", value: amount(money.totalCents) },
    { label: "Paid", value: amount(money.paidCents) },
    ...(money.returnedCents > 0 ? [{ label: "Refunded", value: amount(money.returnedCents) }] : []),
    { label: BALANCE_OWING_LABEL, value: amount(money.owedCents) },
    ...(money.unconfirmedCents > 0 ? [{ label: PAYMENT_NOT_CONFIRMED_LABEL, value: amount(money.unconfirmedCents) }] : []),
  ];
}

export async function PortalPartPaid({ studioId, clientId, timezone }: Props) {
  const visits = await listPortalPartPaidVisits({ studioId, clientId }).catch(() => null);
  if (visits?.length === 0) return null;
  return <section className="my-4 rounded-xl border border-line bg-surface p-5" aria-labelledby="portal-part-paid-heading" data-testid="portal-part-paid">
    <h3 id="portal-part-paid-heading" className="font-serif text-xl">Visits with a balance</h3>
    {!visits ? <p role="status" className="mt-2 text-sm text-fg-muted">We couldn’t check your visit balances. Please try again.</p>
      : <>
        <ul className="mt-2 divide-y divide-line">{visits.map((visit) => {
          const date = new Date(visit.startsAt).toLocaleDateString("en-CA", { dateStyle: "medium", timeZone: timezone });
          const rows = amountRows(visit);
          return <li key={visit.id} className="py-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="min-w-0 break-words">{visit.serviceName ?? "Visit"}<span className="block text-xs text-fg-muted">{date}</span></p>
              <p className="font-medium">{visit.money && !visit.money.nothingConfirmed ? PART_PAID_LABEL : PAYMENT_NOT_CONFIRMED_LABEL}</p>
            </div>
            {rows.length > 0
              ? <dl className="mt-2 grid max-w-sm grid-cols-[1fr_auto] gap-x-6 gap-y-1 tabular-nums">{rows.map((row) => <div key={row.label} className="contents">
                <dt className="text-fg-muted">{row.label}</dt><dd className="text-right">{row.value}</dd>
              </div>)}</dl>
              : <p className="mt-2 text-fg-muted">A payment for this visit is still being checked, so the balance isn’t final yet.</p>}
          </li>;
        })}</ul>
        <p className="mt-2 text-sm text-fg-muted">Questions about a balance? Contact the studio.</p>
      </>}
  </section>;
}
