import type { TaxCardRow } from "@/lib/billing/tax/settings-card";
import type { ServiceTaxRow } from "@/lib/billing/tax/service-choice";
import { NewTaxForm, ServiceTaxSelect, StopTaxButton } from "./TaxForms";

export function TaxesCard({ rows, services }: { rows: readonly TaxCardRow[]; services: readonly ServiceTaxRow[] }) {
  const hasEndedTax = services.some((service) => service.endedLabel);
  return (
    <section aria-labelledby="studio-taxes-heading" data-testid="studio-taxes-card" className="overflow-hidden rounded-lg border border-line bg-surface">
      <div className="p-5 sm:p-6">
        <h3 id="studio-taxes-heading" className="text-base font-medium text-fg">Tax rates</h3>
        {rows.length === 0 ? (
          <p className="mt-4 text-sm text-fg-muted">{hasEndedTax ? "No current taxes." : "No taxes set up."}</p>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <span className="min-w-0 break-words text-sm font-medium text-fg">{row.label}</span>
                <span className="text-sm text-fg">
                  {row.rate}
                  {row.starts && <span className="ml-2 text-fg-muted">{row.starts}</span>}
                </span>
                <StopTaxButton id={row.id} label={row.label} kind={row.withdrawable ? "withdraw" : "end"} />
              </li>
            ))}
          </ul>
        )}
        {rows.length === 0 ? <NewTaxForm /> : (
          <details className="mt-3">
            <summary className="cursor-pointer py-2 text-sm font-medium text-fg">Add another rate</summary>
            <NewTaxForm />
          </details>
        )}
        {services.length > 0 && (rows.length > 0 || hasEndedTax) && (
          <div className="mt-6 border-t border-line pt-4">
            <h4 className="text-sm font-medium text-fg">Services</h4>
            <p className="mt-1 text-sm text-fg-muted">Select a rate or “Not taxed” for each service. Changes save automatically and also apply to earlier visits that are not paid yet and to payments you correct. To stop a tax, end it instead of choosing “Not taxed”: unpaid visits from before then keep their tax.</p>
            <ul className="mt-2 divide-y divide-line">
              {services.map((service) => (
                <li key={service.serviceId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                  <span className="flex min-w-0 flex-col break-words">
                    <span className="text-sm font-medium text-fg">{service.name}</span>
                    {service.preview && (
                      <span className="text-sm text-fg-muted">
                        {service.preview}
                        {service.starts && <span className="ml-2">{service.starts}</span>}
                      </span>
                    )}
                  </span>
                  <ServiceTaxSelect
                    key={`${service.decided}:${service.taxId}`}
                    serviceId={service.serviceId}
                    name={service.name}
                    decided={service.decided}
                    taxId={service.taxId}
                    endedLabel={service.endedLabel}
                    taxes={rows}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
