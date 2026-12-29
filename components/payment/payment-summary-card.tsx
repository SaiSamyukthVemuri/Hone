import { SuccessCheck } from "@/components/ui/success-check";
import { formatMoney } from "@/lib/billing/payment-jurisdiction";
import type { PaymentSummary } from "@/lib/payments/payment-summary-presenter";

const TONE_DOT: Record<Exclude<PaymentSummary["tone"], "paid">, string> = {
  ready: "bg-blue-500",
  processing: "bg-amber-500",
  issue: "bg-red-500",
  neutral: "bg-neutral-400",
};

export function PaymentSummaryCard({
  summary,
  justConfirmed = false,
  heading = "Payment",
  subLine,
  receiptHref = null,
  children,
}: {
  summary: PaymentSummary;
  justConfirmed?: boolean;
  heading?: string;
  subLine?: React.ReactNode;
  receiptHref?: string | null;
  children?: React.ReactNode;
}) {
  const amount = summary.amountCents == null ? "" : formatMoney(summary.amountCents, summary.currency);
  const headlineText = summary.tone === "issue" ? "Payment issue" : heading;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5" data-testid="payment-summary">
        <h3 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          {headlineText}
        </h3>
        <p
          role="status"
          data-testid={`payment-summary-${summary.kind}`}
          className="flex items-center gap-2 text-base font-semibold"
        >
          {summary.tone === "paid" ? (
            <SuccessCheck still={!justConfirmed} />
          ) : (
            <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${TONE_DOT[summary.tone]}`} />
          )}
          <span>
            {summary.headline}
            {amount ? ` · ${amount}` : ""}
          </span>
        </p>
        {subLine ? (
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {subLine}
          </p>
        ) : null}
        {receiptHref ? (
          <a href={receiptHref} data-testid="payment-summary-receipt-link" className="text-sm font-medium underline underline-offset-2">
            View receipt
          </a>
        ) : null}
      </div>
      {children}
    </div>
  );
}
