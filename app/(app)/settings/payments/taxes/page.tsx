import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { loadStudioCountryView } from "@/lib/billing/studio-country-server";
import { loadTaxCardRows } from "@/lib/billing/tax/settings-card-server";
import { EXEMPT } from "@/lib/billing/tax/setup-draft";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { TaxesCard } from "../TaxesCard";
import { TaxSetupFlow } from "./TaxSetupFlow";

export const dynamic = "force-dynamic";

export default async function TaxesPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only the studio owner can manage taxes.</OwnerOnlyNotice>;
  }

  const settings = await loadTaxCardRows({ practitioner, studio });
  const read = settings ? await getStudioPaymentJurisdiction(studio.id) : null;
  const jurisdiction = read?.ok ? read.jurisdiction : null;
  const countryView = settings && !jurisdiction ? await loadStudioCountryView(studio.id) : null;
  return (
    <section className="flex flex-col gap-6">
      <SettingsViewHeading title="Taxes" scope={STUDIO_WIDE_SCOPE}>
        {settings ? "Charge tax on your services and show it on client receipts." : "Tax settings are unavailable for this studio right now."}
      </SettingsViewHeading>
      {settings && (settings.collection === "on" ? (
        <TaxesCard rows={settings.rows} services={settings.services} currency={jurisdiction?.currency ?? null} version={settings.version} />
      ) : (
        <TaxSetupFlow
          studioId={studio.id}
          userId={practitioner.id}
          version={settings.version}
          country={jurisdiction?.country ?? null}
          currency={jurisdiction?.currency ?? null}
          countryView={countryView}
          registration={settings.registration}
          savedRates={settings.rows.map((row) => ({ id: row.id, label: row.label, rateMilliPct: row.rateMilliPct, effectiveFrom: row.effectiveFrom }))}
          services={settings.services.map((s) => ({
            serviceId: s.serviceId,
            name: s.name,
            priceCents: s.priceCents,
            choice: s.taxId ?? (s.decided ? EXEMPT : null),
          }))}
        />
      ))}
    </section>
  );
}
