import { formatCadFromCents } from "@/lib/billing/cad-amount";
import { computeServiceLineTax } from "@/lib/billing/tax/engine";
import { taxCardRows, type StudioTaxRow } from "@/lib/billing/tax/settings-card";

export type ServiceRow = { id: string; name: string; price_cents: number | null };
export type ServiceChoiceRow = { service_id: string; choice: string; studio_tax_id: string | null };
export type ServiceTaxRow = { serviceId: string; name: string; decided: boolean; taxId: string | null; endedLabel: string | null; preview: string | null; starts: string | null };

export function taxPreview(priceCents: number, tax: Pick<StudioTaxRow, "id" | "label" | "rate_milli_pct">): string | null {
  const line = computeServiceLineTax({
    priceCents,
    choice: {
      kind: "named_tax",
      pricingMode: "exclusive",
      tax: { studioTaxId: tax.id, name: tax.label, rateMilliPct: tax.rate_milli_pct, registrationNumber: null },
    },
  });
  if (!line.ok) return null;
  const { subtotalCents, taxCents, totalCents } = line.value;
  return `${formatCadFromCents(subtotalCents)} + ${formatCadFromCents(taxCents)} ${tax.label} = ${formatCadFromCents(totalCents)}`;
}

export function serviceTaxRows(
  services: readonly ServiceRow[],
  choices: readonly ServiceChoiceRow[],
  taxes: readonly StudioTaxRow[],
  now: Date,
  timeZone: string,
): ServiceTaxRow[] {
  const listed = new Map(taxCardRows(taxes, now, timeZone).map((row) => [row.id, row]));
  const byId = new Map(taxes.map((t) => [t.id, t]));
  return services.map((service) => {
    const choice = choices.find((c) => c.service_id === service.id);
    const taxId = choice?.choice === "named_tax" && choice.studio_tax_id && listed.has(choice.studio_tax_id) ? choice.studio_tax_id : null;
    const tax = taxId ? byId.get(taxId) : undefined;
    return {
      serviceId: service.id,
      name: service.name,
      decided: choice !== undefined,
      taxId,
      endedLabel: choice?.choice === "named_tax" && choice.studio_tax_id && !taxId ? byId.get(choice.studio_tax_id)?.label ?? null : null,
      preview: tax && service.price_cents !== null ? taxPreview(service.price_cents, tax) : null,
      starts: taxId ? listed.get(taxId)?.starts ?? null : null,
    };
  });
}
