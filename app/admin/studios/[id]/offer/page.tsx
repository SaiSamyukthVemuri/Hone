import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { EMPTY_FORM, type StudioForm } from "@/lib/commercial/offer";
import { loadStudioCommercial, ownersChoosePlans } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { PLANS } from "@/lib/subscriptions/plans";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readReceptionistInvites } from "@/lib/team-seats/front-desk-rollout";
import { OfferWizard } from "../../offer-wizard";
import { wizardZones } from "../../wizard-zones";

export const dynamic = "force-dynamic";
export const metadata = { title: "Change the offer · Admin", robots: { index: false, follow: false } };

export default async function ChangeOfferPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  if (!STUDIO_ID_SHAPE.test(id)) notFound();
  const [{ data: studio }, commercial] = await Promise.all([
    createAdminClient().from("studios").select("name, slug, timezone, owner_email").eq("id", id).maybeSingle(),
    loadStudioCommercial(id),
  ]);
  if (!studio) notFound();
  const open = commercial?.open;
  const account = commercial?.account;
  if (!open || !account || commercial.inForce) redirect(`/admin/studios/${id}`);

  const seats = PLANS[open.plan];
  const initial: StudioForm = {
    ...EMPTY_FORM, name: studio.name, slug: studio.slug ?? "", timezone: studio.timezone, ownerEmail: studio.owner_email, ownerFirstName: account.firstName,
    ownerLastName: account.lastName, ownerPhone: account.phone ?? "", country: account.country, region: account.region, expectedGoLive: account.expectedGoLive ?? "",
    acquisitionSource: account.source ?? "", internalNotes: account.notes ?? "", plan: open.plan,
    customSeats: open.practitioners !== seats.practitionerLimit || open.receptionists !== seats.receptionistLimit,
    practitioners: String(open.practitioners), receptionists: String(open.receptionists), arrangement: open.arrangement, freeThrough: open.freeThrough ?? "",
  };
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Change the offer" description={`${studio.name}. The offer the owner has now stops working when you save this one.`} />
      <OfferWizard mode={{ kind: "revise", studioId: id, base: open.id }} initial={initial} origin={getRequiredAppOrigin()} zones={wizardZones()} planPage={ownersChoosePlans()} frontDesk={await readReceptionistInvites(id)} />
    </div>
  );
}
