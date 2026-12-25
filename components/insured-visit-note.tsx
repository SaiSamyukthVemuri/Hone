import type { ReactNode } from "react";
import type { VisitInsurance } from "@/lib/insurance/visit-insurance";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";

export function InsuredVisitNote({ insurance, currency, className = "", onRetry, children }: {
  insurance: VisitInsurance;
  currency: PaymentCurrency | null;
  className?: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  if (!insurance) return null;
  const unread = insurance === "unreadable";
  const copay = !unread && insurance.copayCents ? ` The copay on file is ${formatMoney(insurance.copayCents, currency)}.` : "";
  return (
    <div role={unread ? "alert" : undefined} data-testid={unread ? "insurance-unreadable" : "insurance-offer"} className={`rounded-lg border border-line p-4 ${className}`}>
      <p className="text-sm text-neutral-700 dark:text-neutral-300">
        {unread
          ? "Hone could not check whether insurance pays part of this visit, so payment can't be taken yet."
          : `Insurance pays part of this visit.${copay} Take only the client's part.`}
      </p>
      {unread && onRetry && (
        <button type="button" onClick={onRetry} className="mt-2 inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800">
          Check again
        </button>
      )}
      {!unread && children}
    </div>
  );
}
