import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";
import { PendingLink } from "@/components/pending-link";
import { ProfilePanel, PROFILE_TEXT_ACTION } from "@/components/profile-panel";
import { buttonClasses } from "@/components/ui/button";
import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { localDateString } from "@/lib/booking/tz";
import { isRealLocalDate } from "@/lib/business-analytics/period";
import { isYearMonth } from "@/lib/finance/statement-period";
import { describeReceiptPeriodDownload, PERIOD_RECEIPT_PDF_MAX_RECEIPTS, RECEIPT_PERIOD_CHOICES, resolveReceiptPeriod, type ReceiptPeriodParams } from "@/lib/billing/receipt-period";
import { loadOwnerCardReceipts } from "@/lib/billing/owner-card-receipts";
import { loadOwnerRecordedPaymentReceipts } from "@/lib/billing/owner-recorded-payment-receipts";
import { formatReceiptAmount } from "@/lib/billing/receipt-document";
import { receiptDownloadHref, receiptViewHref, recordedPaymentReceiptDownloadHref, recordedPaymentReceiptViewHref, selectedReceiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { SETTLEMENT_ACTION_LABEL } from "@/lib/billing/settlement-types";
import { chargeReasonLabel } from "@/lib/email/templates/payment-receipt";

const FILTER_FIELD = cx("rounded-lg border border-line-strong bg-surface px-2 text-sm text-fg", CONTROL_MIN_TOUCH, FOCUS_RING);

export async function renderOwnerReceipts({ studioTimezone, params, filterAction, navigation, ...scope }: {
  viewer: { role: string | null };
  studioId: string;
  clientId: string;
  studioTimezone: string;
  params: ReceiptPeriodParams;
  filterAction: string;
  navigation: Record<string, string>;
}) {
  if (scope.viewer.role !== "owner") return null;

  const today = localDateString(new Date(), studioTimezone);
  const resolved = resolveReceiptPeriod(params, today);
  const kind = resolved.ok ? resolved.period.kind : resolved.kind;
  const [cards, recorded] = resolved.ok ? await Promise.all([
    loadOwnerCardReceipts({ ...scope, studioTimezone, period: resolved.period }),
    loadOwnerRecordedPaymentReceipts({ ...scope, studioTimezone, period: resolved.period }),
  ]) : [null, null];
  const cardRows = cards?.ok ? cards.rows.map((row) => ({
    key: `attempt:${row.id}`,
    visitId: row.appointment_id,
    name: "attempt",
    value: row.id,
    label: chargeReasonLabel(row.charge_reason),
    detail: null,
    date: row.charged_at,
    amount: formatReceiptAmount(row.amount_cents, row.currency),
    href: receiptDownloadHref(scope.clientId, row.id, scope.studioId),
    viewHref: receiptViewHref(scope.clientId, row.id),
  })) : [];
  const recordedRows = recorded?.ok ? recorded.rows.map((row) => ({
    key: `${row.source}:${row.id}`,
    visitId: row.appointmentId,
    name: "recorded",
    value: `${row.source}:${row.id}`,
    label: SETTLEMENT_ACTION_LABEL[row.method],
    detail: row.method === "waived" ? `${formatReceiptAmount(row.amountCents, row.currency)} waived` : "Studio-recorded",
    date: row.confirmedAt ?? row.recordedAt,
    amount: formatReceiptAmount(row.method === "waived" ? 0 : row.amountCents, row.currency),
    href: recordedPaymentReceiptDownloadHref(scope.clientId, row, scope.studioId),
    viewHref: recordedPaymentReceiptViewHref(scope.clientId, row),
  })) : [];
  const allRows = [...cardRows, ...recordedRows].sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || b.key.localeCompare(a.key));
  const rows = kind === "recent" ? allRows.slice(0, 10) : allRows;
  const visits = new Map<string, string>();
  for (const { visitId, date } of rows) {
    if (visitId && !visits.has(visitId)) visits.set(visitId, date);
  }
  const complete = cards?.ok && recorded?.ok;
  const periodDownload = resolved.ok && complete && rows.length > 0 ? describeReceiptPeriodDownload(resolved.period) : null;
  const dateFormat = new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeZone: studioTimezone });
  const currentMonth = today.slice(0, 7);
  const currentYear = today.slice(0, 4);
  const monthInput = typeof params.receipt_month === "string" && isYearMonth(params.receipt_month) ? params.receipt_month : currentMonth;
  const yearInput = typeof params.receipt_year === "string" && /^\d{4}$/.test(params.receipt_year) ? params.receipt_year : currentYear;

  return (
    <ProfilePanel title="Receipts" description="Paid amounts, newest first. Outstanding balances are not receipts." testId="owner-card-receipts">
      <PendingGetForm action={filterAction} className="group mb-4 flex flex-wrap items-end gap-3" aria-label="Receipt period" noValidate>
        {Object.entries(navigation).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
        <label className="flex flex-col gap-1 text-xs text-fg-muted">
          Period
          <select name="receipt_period" defaultValue={kind} className={FILTER_FIELD}>
            {Object.entries(RECEIPT_PERIOD_CHOICES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="hidden flex-col gap-1 text-xs text-fg-muted group-has-[option[value=month]:checked]:flex">
          Month
          <input type="month" name="receipt_month" defaultValue={monthInput} max={currentMonth} className={FILTER_FIELD} />
        </label>
        <label className="hidden flex-col gap-1 text-xs text-fg-muted group-has-[option[value=year]:checked]:flex">
          Year
          <input type="number" name="receipt_year" defaultValue={yearInput} min="1900" max={currentYear} className={FILTER_FIELD} />
        </label>
        <div className="hidden flex-wrap gap-3 group-has-[option[value=custom]:checked]:flex">
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            From
            <input type="date" name="receipt_from" defaultValue={isRealLocalDate(params.receipt_from) ? params.receipt_from : `${currentMonth}-01`} max={today} className={FILTER_FIELD} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            To
            <input type="date" name="receipt_to" defaultValue={isRealLocalDate(params.receipt_to) ? params.receipt_to : today} max={today} className={FILTER_FIELD} />
          </label>
        </div>
        <PendingSubmit className={buttonClasses({ variant: "secondary" })}>Show receipts</PendingSubmit>
      </PendingGetForm>
      {periodDownload && (
        rows.length <= PERIOD_RECEIPT_PDF_MAX_RECEIPTS ? (
          <form method="post" action={selectedReceiptDownloadHref(scope.clientId, scope.studioId)} className="mb-4">
            {Object.entries(periodDownload.fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
            <button type="submit" className={buttonClasses({ variant: "secondary" })}>
              {kind === "history" ? "Download full receipt history" : `Download receipts for ${periodDownload.label}`}
            </button>
          </form>
        ) : (
          <p className="mb-4 text-sm text-fg-muted">Choose a shorter receipt period to download one PDF.</p>
        )
      )}
      {!resolved.ok && (
        <p role="status" className="text-sm text-fg-muted">{resolved.message}</p>
      )}
      {resolved.ok && !complete && (
        <p role="status" className="text-sm text-fg-muted">
          {(cards?.ok === false && cards.reason === "too_many") || (recorded?.ok === false && recorded.reason === "too_many")
            ? "This period has too many receipts. Choose a shorter date range."
            : rows.length > 0 ? "Some receipts are temporarily unavailable." : "Receipts are temporarily unavailable."}
        </p>
      )}
      {complete && rows.length === 0 && (
        <p className="text-sm text-fg-muted">{kind === "recent" || kind === "history" ? "No receipts yet." : "No receipts in this period."}</p>
      )}
      {complete && visits.size > 0 && (
        <details className="mb-4 border-y border-line py-2">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-fg">Download by visit</summary>
          <form method="post" action={selectedReceiptDownloadHref(scope.clientId, scope.studioId)} className="pb-2">
            <fieldset>
              <legend className="text-sm text-fg-muted">Select up to 10 visits. Dates show the latest listed payment.</legend>
              {[...visits].map(([visitId, date]) => (
                <label key={visitId} className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="checkbox" name="visit" value={visitId} />
                  <time dateTime={date}>{dateFormat.format(new Date(date))}</time>
                </label>
              ))}
            </fieldset>
            <button type="submit" className={buttonClasses({ variant: "secondary", className: "mt-3" })}>
              Download visit receipts
            </button>
          </form>
        </details>
      )}
      {rows.length > 0 && (
        <form method="post" action={selectedReceiptDownloadHref(scope.clientId, scope.studioId)}>
          <ul className="divide-y divide-line">
            {rows.map((row) => {
              const date = dateFormat.format(new Date(row.date));
              const label = `${row.label}, ${row.amount}, ${date}`;
              return (
                <li key={row.key} className="flex min-w-0 items-center justify-between gap-3 py-1 text-sm">
                  <label className="flex min-h-[44px] min-w-0 items-center gap-3">
                    <input type="checkbox" name={row.name} value={row.value} aria-label={`Select ${label}`} />
                    <span className="min-w-0">
                      <span className="block font-medium text-fg">{row.label}</span>
                      <span className="block text-xs text-fg-muted">
                        <time dateTime={row.date}>{date}</time> · {row.amount}{row.detail ? ` · ${row.detail}` : ""}
                      </span>
                    </span>
                  </label>
                  <span className="flex shrink-0 items-center gap-3">
                    <PendingLink href={row.viewHref} pendingLabel="Opening the receipt…" aria-label={`View receipt for ${label}`} className={PROFILE_TEXT_ACTION}>
                      View
                    </PendingLink>
                    <a download href={row.href} aria-label={`Download PDF for ${label}`} className={PROFILE_TEXT_ACTION}>
                      Download PDF
                    </a>
                  </span>
                </li>
              );
            })}
          </ul>
          {rows.length > 10 && <p className="mt-3 text-xs text-fg-muted">Select up to 10 receipts for one PDF.</p>}
          <button type="submit" className={buttonClasses({ variant: "secondary", className: "mt-3" })}>
            Download selected receipts
          </button>
        </form>
      )}
    </ProfilePanel>
  );
}
