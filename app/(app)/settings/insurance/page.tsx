import Link from "next/link";

import { InsuranceSettingsForm, PayerForm, ProviderForm } from "@/components/insurance/settings-form";
import { KeepSaved, More } from "@/components/insurance/save-form";
import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { buttonClasses } from "@/components/ui/button";
import { getActiveServices } from "@/lib/booking/queries";
import { insuranceAccess, loadCountry, loadPayers, loadProviders, loadSettings } from "@/lib/insurance/server";
import { INSURANCE_PATH } from "@/lib/insurance/words";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";
export const metadata = { title: "Insurance" };

export default async function InsuranceSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only the studio owner can manage insurance.</OwnerOnlyNotice>;
  const access = await insuranceAccess(studio.id);
  if (!access.available) return <section><SettingsViewHeading title="Insurance">Insurance isn&apos;t available for this studio yet.</SettingsViewHeading></section>;
  const place = await loadCountry(studio.id);
  if (!place) {
    return (
      <section className="flex flex-col gap-8">
        <SettingsViewHeading title="Insurance">Set up payments first, so Hone knows your country and currency.</SettingsViewHeading>
        <div><Link href="/settings/payments/setup" className={buttonClasses({ variant: "primary" })}>Payment setup</Link></div>
      </section>
    );
  }
  const supabase = await createClient();
  const [settings, services, team] = await Promise.all([
    loadSettings(studio.id), getActiveServices(studio.id),
    supabase.from("practitioners").select("id, display_name").eq("studio_id", studio.id).eq("active", true).order("display_name"),
  ]);
  if (team.error) throw new Error("Failed to load the team");
  const on = settings?.enabled === true;
  const [payers, providers] = on ? await Promise.all([loadPayers(studio.id), loadProviders(studio.id)]) : [[], []];
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Insurance">Keep client insurance, prepare claims and record what insurers pay. Hone doesn&apos;t decide coverage and doesn&apos;t send claims.</SettingsViewHeading>
      {on && <div><Link href={INSURANCE_PATH} className={buttonClasses()}>Open insurance</Link></div>}
      <KeepSaved><InsuranceSettingsForm key={settings?.revision ?? 0} initial={settings} country={place.country} services={services.map((s) => ({ id: s.id, name: s.name }))} /></KeepSaved>
      {on && (
        <div className="flex flex-col gap-3" data-testid="insurance-payers">
          <h3 className="text-lg font-medium text-fg">Insurers</h3>
          {payers.filter((p) => !p.archived_at).map((p) => <More key={`${p.id}${p.revision}`} label={p.name}><PayerForm payer={p} /></More>)}
          <More label="Add an insurer" open={payers.every((p) => p.archived_at)}><PayerForm /></More>
          {payers.some((p) => p.archived_at) && <More label="Insurers you stopped using">{payers.filter((p) => p.archived_at).map((p) => <More key={`${p.id}${p.revision}`} label={p.name}><PayerForm payer={p} /></More>)}</More>}
        </div>
      )}
      {on && (
        <div className="flex flex-col gap-3">
          <h3 className="text-lg font-medium text-fg">Practitioner details for claims</h3>
          {(team.data ?? []).map((p) => {
            const row = providers.find((x) => x.practitioner_id === p.id);
            return <More key={`${p.id}${row?.revision ?? 0}`} label={p.display_name ?? "Practitioner"}><ProviderForm id={p.id} country={place.country} details={row?.details ?? {}} revision={row?.revision ?? null} /></More>;
          })}
        </div>
      )}
    </section>
  );
}
