import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";

export function CheckoutTaxRows({ totalCents, taxCents, label, currency }: {
  totalCents: number;
  taxCents: number;
  label?: string | null;
  currency: PaymentCurrency | null;
}) {
  return (
    <>
      <dt>Subtotal</dt>
      <dd className="text-right tabular-nums">{formatMoney(totalCents - taxCents, currency)}</dd>
      <dt className="min-w-0 break-words">{label ?? "Tax"}</dt>
      <dd className="text-right tabular-nums">{formatMoney(taxCents, currency)}</dd>
    </>
  );
}
