import Link from "next/link";

import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { PART_PAID_LABEL, partPaidText } from "@/lib/billing/part-paid";
import { formatMoney, parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import type { ReportingPeriod } from "@/lib/booking/reporting-period";
import { localDateString } from "@/lib/booking/tz";
import { loadUnpaidAttention, UNPAID_DEFAULT_WINDOW_DAYS, type UnpaidLoad } from "@/lib/dashboard/unpaid-attention";
import { dashboardUnpaidEnabled } from "@/lib/dashboard/unpaid-gate";
import { UNKNOWN_EXPLANATION } from "@/lib/finance/financial-copy";
import { loadPracticeMoneyFigures, type PracticeMoneyFigures } from "@/lib/finance/practice-money";

export async function PracticeFigures({
  studio,
  viewerIsOwner,
  period,
  owedAll,
}: {
  studio: { id: string; timezone: string };
  viewerIsOwner: boolean;
  period: ReportingPeriod;
  owedAll: boolean;
}) {
  if (!viewerIsOwner) return null;
  const [money, owed] = await Promise.all([
    loadPracticeMoneyFigures(studio.id, studio.timezone, period, { viewerIsOwner: true }).catch(() => null),
    dashboardUnpaidEnabled()
      ? loadUnpaidAttention({
          studioId: studio.id,
          studioTimezone: studio.timezone,
          viewerIsOwner: true,
          now: new Date(),
          windowDays: owedAll ? null : UNPAID_DEFAULT_WINDOW_DAYS,
        }).catch((): UnpaidLoad => ({ ok: false }))
      : null,
  ]);
  return (
    <>
      <ServiceValue money={money} />
      <Payments money={money} />
      {owed && <StillOwed owed={owed} period={period} owedAll={owedAll} timezone={studio.timezone} />}
    </>
  );
}

export function PracticeFiguresPending() {
  return (
    <p role="status" className="text-sm text-fg-muted">
      Loading service value and payments…
    </p>
  );
}

const PANEL = "flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4";
const HEADING = "text-sm font-semibold";
const TEXT_LINK = cx("inline-flex min-h-[44px] items-center self-start rounded-sm text-sm underline", FOCUS_RING);

function Unavailable() {
  return <p className="text-sm text-fg">{UNKNOWN_EXPLANATION.unavailable}</p>;
}

function Figure({ label, value, note }: { label: string; value: string | number; note?: string | null }) {
  return (
    <div className="border-t border-line py-3 first:border-t-0">
      <div className="flex items-baseline justify-between gap-4">
        <span className="text-sm">{label}</span>
        <span className="tabular-nums text-sm font-medium">{value}</span>
      </div>
      {note ? <p className="text-xs text-fg">{note}</p> : null}
    </div>
  );
}

const dollars = (cents: number | null) => (cents === null ? "Not available" : `$${(cents / 100).toFixed(2)}`);
const withoutPriceNote = (n: number) => (n === 0 ? null : n === 1 ? "1 visit has no price and is left out." : `${n} visits have no price and are left out.`);

function ServiceValue({ money }: { money: PracticeMoneyFigures | null }) {
  return (
    <section data-testid="practice-service-value" className={PANEL}>
      <h2 className={HEADING}>Service value</h2>
      {money ? (
        <>
          <div className="flex flex-col">
            <Figure label="Booked service value" value={dollars(money.bookedValueCents)} note={withoutPriceNote(money.bookedWithoutPrice)} />
            <Figure label="Completed service value" value={dollars(money.completedValueCents)} note={withoutPriceNote(money.completedWithoutPrice)} />
          </div>
          <p className="max-w-[68ch] text-xs leading-relaxed text-fg">
            Values are based on booked service prices, not collected live payments. Analytics can show a different
            completed value, because it uses the price recorded for each visit.
          </p>
          <Link href="/financials/books#service-value" className={TEXT_LINK}>See the visits behind these figures in Books</Link>
        </>
      ) : (
        <Unavailable />
      )}
    </section>
  );
}

function Payments({ money }: { money: PracticeMoneyFigures | null }) {
  return (
    <section data-testid="practice-payments" className={PANEL}>
      <h2 className={HEADING}>Payments</h2>
      {money ? (
        <>
          <div className="flex flex-col">
            <Figure label="Live payments" value={money.livemode ? "On" : "Off"} />
            {!money.livemode && <Figure label="Test payments" value="Available" />}
            {!money.livemode && <Figure label="Collected revenue" value="Not enabled yet" />}
            <Figure label={money.livemode ? "Payments charged" : "Test payments charged"} value={money.charged} />
            <Figure label={money.livemode ? "Refunds" : "Test refunds"} value={money.refunds} />
          </div>
          {!money.livemode && (
            <p className="text-xs text-fg">Collected revenue will appear after live payments are enabled.</p>
          )}
        </>
      ) : (
        <Unavailable />
      )}
    </section>
  );
}

const moneyIn = (currency: string) => (cents: number) => formatMoney(cents, parsePaymentCurrency(currency));

function StillOwed({
  owed,
  period,
  owedAll,
  timezone,
}: {
  owed: UnpaidLoad;
  period: ReportingPeriod;
  owedAll: boolean;
  timezone: string;
}) {
  return (
    <section data-testid="practice-still-owed" className={PANEL}>
      <h2 className={HEADING}>Outstanding payments</h2>
      {owed.ok ? (
        <>
          {owed.items.length === 0 ? (
            <p className="text-sm text-fg">No finished visit has a balance Hone can see.</p>
          ) : (
            <ul className="flex flex-col">
              {owed.items.map((v) => (
                <li
                  key={v.appointmentId}
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-line py-3 first:border-t-0"
                >
                  <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                    {v.clientName}
                    <span className="text-fg-muted"> · {localDateString(new Date(v.endsAt), timezone)}</span>
                    {v.partPaid && v.balance.kind === "owed" && (
                      <span data-testid="still-owed-part-paid" className="block tabular-nums">
                        {PART_PAID_LABEL} · {partPaidText(v.partPaid, moneyIn(v.balance.currency))}
                      </span>
                    )}
                  </span>
                  <span className="flex items-baseline gap-4 text-sm">
                    <span className="tabular-nums font-medium">
                      {v.balance.kind === "owed"
                        ? moneyIn(v.balance.currency)(v.balance.outstandingCents)
                        : "Amount unavailable"}
                    </span>
                    <Link href={`/calendar/${v.appointmentId}`} className="inline-flex min-h-[44px] items-center underline">
                      Open appointment
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="max-w-[68ch] text-xs leading-relaxed text-fg">
            {owed.windowDays === null
              ? "All finished visits with a balance, whatever period is chosen above."
              : `Visits finished in the last ${owed.windowDays} days, whatever period is chosen above.`}{" "}
            Amounts are what Hone can see from recorded payments.
            {owed.unlisted > 0 &&
              (owed.unlisted === 1
                ? " 1 finished visit has no price or payment detail Hone can verify, so it is not listed."
                : ` ${owed.unlisted} finished visits have no price or payment detail Hone can verify, so they are not listed.`)}
            {owed.notReturned > 0 && " Some older or additional ones are not shown, so this may not be everything."}
          </p>
          <Link
            href={`/financials?period=${period}${owedAll ? "" : "&unpaid=all"}`}
            className={TEXT_LINK}
          >
            {owedAll ? "Show last 90 days only" : "Show all outstanding"}
          </Link>
        </>
      ) : (
        <Unavailable />
      )}
    </section>
  );
}
