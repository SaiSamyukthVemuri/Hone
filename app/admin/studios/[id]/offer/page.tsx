import { notFound, redirect } from "next/navigation";
import { Notice } from "@/components/admin/kit";
import { loadSample } from "@/lib/admin/business/book-reads";
import { readStudioClientFee } from "@/lib/admin/platform-fee";
import { isSampleStudio, sampleOfferForm } from "@/lib/admin/studio-page";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { EMPTY_FORM, offerFields, type StudioForm } from "@/lib/commercial/offer";
import { changesSubscriptions } from "@/lib/commercial/stripe-test-mode";
import { loadStudioCommercial, ownersChoosePlans, paidOffersOpen } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readReceptionistInvites } from "@/lib/team-seats/front-desk-rollout";
import { OfferWizard, type WizardMode } from "../../offer-wizard";
import { wizardZones } from "../../wizard-zones";

export const dynamic = "force-dynamic";
export const metadata = { title: "Change offer · Admin", robots: { index: false, follow: false } };

const ALL = { standard: true, dollar: true };

export default async function ChangeOfferPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  const shared = { title: "Change offer", origin: getRequiredAppOrigin(), zones: wizardZones(), planPage: ownersChoosePlans() };
  if (isSampleStudio(id)) {
    const sample = await loadSample();
    const own = sample && sampleOfferForm(sample, id);
    if (!own) notFound();
    return <OfferWizard {...shared} mode={{ kind: "current", studioId: id, subscriber: own.subscriber }} initial={own.form} payable={ALL} frontDesk="available" />;
  }
  if (!STUDIO_ID_SHAPE.test(id)) notFound();
  const admin = createAdminClient();
  const [{ data: studio, error }, commercial, clientFee] = await Promise.all([
    admin.from("studios").select("name, slug, timezone, owner_email").eq("id", id).maybeSingle(),
    loadStudioCommercial(id),
    readStudioClientFee(admin, id),
  ]);
  if (error || !commercial || !clientFee) return <Notice tone="danger" title="The agreement of this studio could not be read">Load the page again before you change anything.</Notice>;
  if (!studio) notFound();
  const { open, account, waiting, inForce, paidPlan } = commercial;
  const known: StudioForm = {
    ...EMPTY_FORM, name: studio.name, slug: studio.slug ?? "", timezone: studio.timezone, ownerEmail: studio.owner_email, ownerFirstName: account?.firstName ?? "",
    ownerLastName: account?.lastName ?? "", ownerPhone: account?.phone ?? "", country: account?.country ?? "", region: account?.region ?? "", expectedGoLive: account?.expectedGoLive ?? "",
    acquisitionSource: account?.source ?? "", internalNotes: account?.notes ?? "",
  };
  const frontDesk = await readReceptionistInvites(id);
  if (open) {
    if (!account) redirect(`/admin/studios/${id}`);
    return <OfferWizard {...shared} clientFee={clientFee} mode={{ kind: "revise", studioId: id, base: open.id }} initial={{ ...known, ...offerFields(open) }} payable={await paidOffersOpen()} frontDesk={frontDesk} />;
  }
  const mode: WizardMode = { kind: "current", studioId: id, subscriber: paidPlan !== null };
  const start = waiting ?? inForce;
  const initial = paidPlan
    ? { ...known, plan: paidPlan, arrangement: "one_dollar", duration: "ongoing", ...(waiting?.plan === paidPlan ? offerFields(waiting) : {}) }
    : { ...known, ...(start ? offerFields(start) : {}) };
  return <OfferWizard {...shared} clientFee={clientFee} mode={mode} initial={initial} payable={paidPlan ? (changesSubscriptions() ? ALL : { standard: false, dollar: false }) : await paidOffersOpen()} frontDesk={frontDesk} />;
}
