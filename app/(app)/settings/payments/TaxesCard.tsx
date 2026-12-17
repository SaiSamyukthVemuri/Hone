import type { TaxCardRow } from "@/lib/billing/tax/settings-card";
import type { ServiceTaxRow } from "@/lib/billing/tax/service-choice";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { priceWithTax } from "@/lib/billing/tax/setup-draft";
import { StatusPill } from "@/components/ui/status-pill";
import { NewTaxForm, ServiceTaxSelect, StopTaxButton, TurnOffTaxButton } from "./TaxForms";

export function TaxesCard({ rows, services, currency, version }: {
  rows: readonly TaxCardRow[];
  services: readonly ServiceTaxRow[];
  currency: PaymentCurrency | null;
  version: number;
}) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (
    <section aria-labelledby="studio-taxes-heading" data-testid="studio-taxes-card" className="flex flex-col gap-5">
      <div data-testid="tax-collection-status" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-2 text-base font-semibold text-fg">
            Tax collection is on
            <StatusPill tone="success">On</StatusPill>
          </p>
          <p className="text-sm text-fg-muted">Hone adds the tax below to each service at checkout and shows it on receipts.</p>
        </div>
        <TurnOffTaxButton version={version} />
      </div>

      <div className="rounded-lg border border-line bg-surface p-4 sm:p-5">
        <h3 id="studio-taxes-heading" className="text-base font-medium text-fg">Tax rates</h3>
        {rows.length === 0 ? (
          <p className="mt-3 text-sm text-fg-muted">No current tax rates.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
                <span className="min-w-0 break-words text-sm font-medium text-fg">{row.label}</span>
                <span className="flex items-center gap-3 text-sm text-fg">
                  <span>
                    {row.rate}
                    {row.starts && <span className="ml-2 text-fg-muted">{row.starts}</span>}
                  </span>
                  <StopTaxButton id={row.id} label={row.label} kind={row.withdrawable ? "withdraw" : "end"} />
                </span>
              </li>
            ))}
          </ul>
        )}
        <details className="mt-2">
          <summary className="cursor-pointer py-2 text-sm font-medium text-fg">Add a rate</summary>
          <NewTaxForm />
        </details>
      </div>

      {rows.length > 0 && services.length > 0 && (
        <div className="rounded-lg border border-line bg-surface p-4 sm:p-5">
          <h3 className="text-base font-medium text-fg">Services</h3>
          <p className="mt-1 text-sm text-fg-muted">Choose a rate or Not taxed for each service. Changes save straight away.</p>
          <ul className="mt-2 divide-y divide-line">
            {services.map((service) => {
              const tax = service.taxId ? byId.get(service.taxId) : undefined;
              const prices = tax ? priceWithTax(service.priceCents, tax.rateMilliPct) : null;
              return (
                <li key={service.serviceId} data-service={service.serviceId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
                  <span className="flex min-w-0 flex-col break-words">
                    <span className="text-sm font-medium text-fg">{service.name}</span>
                    <span className="text-sm tabular-nums text-fg-muted">
                      {service.priceCents === null ? "No price set" : prices
                        ? <>{formatMoney(prices.beforeCents, currency)} <span aria-hidden="true">→</span><span className="sr-only">becomes</span> <span className="text-fg">{formatMoney(prices.afterCents, currency)}</span></>
                        : formatMoney(service.priceCents, currency)}
                      {service.starts && <span className="ml-2">{service.starts}</span>}
                    </span>
                  </span>
                  <ServiceTaxSelect
                    key={`${service.decided}:${service.taxId}`}
                    serviceId={service.serviceId}
                    name={service.name}
                    decided={service.decided}
                    taxId={service.taxId}
                    taxes={rows}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
