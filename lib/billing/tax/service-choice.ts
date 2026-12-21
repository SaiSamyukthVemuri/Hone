import { taxCardRows, type StudioTaxRow } from "@/lib/billing/tax/settings-card";

export type ServiceRow = { id: string; name: string; price_cents: number | null };
export type ServiceChoiceRow = { service_id: string; choice: string; studio_tax_id: string | null };
export type ServiceTaxRow = { serviceId: string; name: string; priceCents: number | null; decided: boolean; taxId: string | null; starts: string | null };

export function serviceTaxRows(
  services: readonly ServiceRow[],
  choices: readonly ServiceChoiceRow[],
  taxes: readonly StudioTaxRow[],
  now: Date,
  timeZone: string,
): ServiceTaxRow[] {
  const listed = new Map(taxCardRows(taxes, now, timeZone).map((row) => [row.id, row]));
  return services.map((service) => {
    const choice = choices.find((c) => c.service_id === service.id);
    const taxId = choice?.choice === "named_tax" && choice.studio_tax_id && listed.has(choice.studio_tax_id) ? choice.studio_tax_id : null;
    return {
      serviceId: service.id,
      name: service.name,
      priceCents: service.price_cents,
      decided: choice !== undefined,
      taxId,
      starts: taxId ? listed.get(taxId)?.starts ?? null : null,
    };
  });
}
