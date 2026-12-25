import { BALANCE_OWING_LABEL, PART_PAID_LABEL, partPaidText, PAYMENT_NOT_CONFIRMED_LABEL } from "@/lib/billing/part-paid";
import { moneyRows, refundStatusLabel, type VisitMoneySummary } from "@/lib/billing/visit-money";
import { STATUS_LABEL, TEST_EXCLUDED_NOTE, type HistoryLine, type VisitPaymentStatus } from "@/lib/billing/visit-payments-core";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { StatusPill } from "@/components/ui/status-pill";

export function VisitPaymentStatusLine({ status, testId }: { status: VisitPaymentStatus; testId: string }) {
  if (status.kind === "none") return null;
  return (
    <p data-testid={testId} className="text-sm font-medium tabular-nums">
      {status.kind === "not_confirmed" ? PAYMENT_NOT_CONFIRMED_LABEL : <>{PART_PAID_LABEL} · {partPaidText(status.partPaid)}</>}
    </p>
  );
}

export function VisitMoneyBlock({ summary, currency, testId = "visit-money", statement = false, stillToCollectCents = null, status = null, entries }: { summary: VisitMoneySummary; currency: PaymentCurrency | null; testId?: string; statement?: boolean; stillToCollectCents?: number | null; status?: VisitPaymentStatus | null; entries?: ReadonlyArray<HistoryLine> }) {
  const { rows, notFinalNote } = moneyRows(summary, { statement });
  const owes = stillToCollectCents !== null && stillToCollectCents > 0;
  const lead = { label: "self-center font-semibold", amount: "text-right text-2xl font-semibold tracking-tight tabular-nums" };
  const plain = { label: "font-semibold", amount: "text-right font-medium tabular-nums" };
  const net = owes ? plain : lead;
  const due = owes ? lead : plain;
  return (
    <div data-testid={testId} className="flex flex-col gap-2">
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {rows.map((r) => (
          <div key={r.key} className="contents">
            <dt className={r.key === "net" ? net.label : "text-fg-muted"}>{r.label}</dt>
            <dd className={r.key === "net" ? net.amount : plain.amount} data-testid={`${testId}-${r.key}`}>{formatMoney(r.cents, currency)}</dd>
          </div>
        ))}
        {stillToCollectCents !== null && status?.kind !== "not_confirmed" && (
          <div className="contents">
            <dt className={due.label}>{BALANCE_OWING_LABEL}</dt>
            <dd className={due.amount} data-testid={`${testId}-still_to_collect`}>{formatMoney(stillToCollectCents, currency)}</dd>
          </div>
        )}
      </dl>
      {status && <VisitPaymentStatusLine status={status} testId={`${testId}-status`} />}
      {entries && entries.length > 0 && (
        <ul aria-label="Payment entries" data-testid={`${testId}-entries`} className="flex flex-col divide-y divide-line text-sm">
          {entries.map((e) => (
            <li key={e.key} data-testid={`${testId}-entry`} data-test-mode={e.test ? "true" : "false"} className="flex items-baseline justify-between gap-3 py-1.5">
              <span>{e.label}<span className="ml-2 text-fg-muted">{STATUS_LABEL[e.status]}</span>{e.test && <span className="mt-0.5 block text-xs text-fg-muted" data-testid={`${testId}-test-note`}>{TEST_EXCLUDED_NOTE}</span>}</span>
              <span className="font-medium tabular-nums">{e.direction === "out" ? "−" : ""}{formatMoney(e.amountCents, currency)}</span>
            </li>
          ))}
        </ul>
      )}
      {refundStatusLabel(summary) ? <p><StatusPill><span data-testid={`${testId}-refund-status`}>{refundStatusLabel(summary)}</span></StatusPill></p> : null}
      {notFinalNote ? <p role="status" data-testid={`${testId}-not-final`} className="text-sm text-fg-muted">{notFinalNote}</p> : null}
    </div>
  );
}
