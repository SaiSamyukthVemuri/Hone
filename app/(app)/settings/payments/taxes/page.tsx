import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { CountryCurrencyPrompt } from "@/components/settings/country-currency-prompt";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { countryNotSet } from "@/lib/billing/studio-country";
import { loadTaxCardRows } from "@/lib/billing/tax/settings-card-server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { CollectionForm } from "../TaxForms";
import { TaxesCard } from "../TaxesCard";

export const dynamic = "force-dynamic";

export default async function TaxesPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only the studio owner can manage taxes.</OwnerOnlyNotice>;
  }

  const settings = await loadTaxCardRows({ practitioner, studio });
  const jurisdiction = settings ? await getStudioPaymentJurisdiction(studio.id) : null;
  const countryMissing = countryNotSet(jurisdiction);
  const readyToCollect = settings !== null && settings.services.some(s => s.taxId) && settings.services.every(s => s.decided);
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Taxes" scope={STUDIO_WIDE_SCOPE}>
        {settings ? "Add a rate, then select it for each taxable service." : "Tax settings are unavailable for this studio right now."}
      </SettingsViewHeading>
      {settings && (
        <>
          <p className="rounded-lg border border-line bg-surface p-4 text-sm text-fg">
            {settings.collection === "on" ? (
              <><strong>Tax collection is on.</strong> Hone adds the selected tax to the service price at checkout from its start date.</>
            ) : (
              <><strong>Tax collection is off.</strong> You can save rates and preview totals. Choose a tax or Exempt for every active service before enabling collection.</>
            )}
          </p>
          <TaxesCard rows={settings.rows} services={settings.services} />
          {settings.collection !== "on" && countryMissing && (
            <CountryCurrencyPrompt>Set your studio&apos;s country and currency before you turn on tax collection.</CountryCurrencyPrompt>
          )}
          {(settings.collection === "on" || (readyToCollect && !countryMissing)) && (
            <CollectionForm enabled={settings.collection === "on"} key={settings.version} version={settings.version} registration={settings.registration} />
          )}
        </>
      )}
    </section>
  );
}
