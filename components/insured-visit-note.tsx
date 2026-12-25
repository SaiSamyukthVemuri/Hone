import type { ReactNode } from "react";
import type { VisitInsurance } from "@/lib/insurance/visit-insurance";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";

export function InsuredVisitNote({ insurance, currency, className = "", children }: {
  insurance: VisitInsurance;
  currency: PaymentCurrency | null;
  className?: string;
  children?: ReactNode;
}) {
  if (!insurance) return null;
  const unread = insurance === "unreadable";
  const copay = !unread && insurance.copayCents ? ` The copay on file is ${formatMoney(insurance.copayCents, currency)}.` : "";
  return (
    <div role={unread ? "alert" : undefined} data-testid={unread ? "insurance-unreadable" : "insurance-offer"} className={`rounded-lg border border-line p-4 ${className}`}>
      <p className="text-sm text-neutral-700 dark:text-neutral-300">
        {unread
          ? "Hone could not check whether insurance pays part of this visit, so no amount is filled in. Reload the page before you take payment."
          : `Insurance pays part of this visit.${copay} Take only the client's part.`}
      </p>
      {children}
    </div>
  );
}
