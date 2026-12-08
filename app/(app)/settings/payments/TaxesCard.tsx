import type { TaxCardRow } from "@/lib/billing/tax/settings-card";
import { NewTaxForm, StopTaxButton } from "./TaxForms";

export function TaxesCard({ rows }: { rows: readonly TaxCardRow[] }) {
  return (
    <section aria-labelledby="studio-taxes-heading" data-testid="studio-taxes-card" className="overflow-hidden rounded-lg border border-line bg-surface">
      <div className="p-5 sm:p-6">
        <h3 id="studio-taxes-heading" className="text-base font-medium text-fg">Taxes</h3>
        <p className="mt-1 text-sm text-fg-muted">The taxes your studio has set up. Hone does not choose rates.</p>
        {rows.length === 0 ? (
          <p className="mt-4 text-sm text-fg-muted">No taxes set up.</p>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <span className="text-sm font-medium text-fg">{row.label}</span>
                <span className="text-sm text-fg">
                  {row.rate}
                  {row.starts && <span className="ml-2 text-fg-muted">{row.starts}</span>}
                </span>
                <StopTaxButton id={row.id} label={row.label} kind={row.withdrawable ? "withdraw" : "end"} />
              </li>
            ))}
          </ul>
        )}
        <NewTaxForm />
      </div>
    </section>
  );
}
