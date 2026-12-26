import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { earliestLastDay } from "@/lib/commercial/access-ending";
import { canEndAccess, endingTarget, loadStudioCommercial } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { checkoutAllowedFor } from "@/lib/subscriptions/plans";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { EndAccessForm } from "./end-access-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "End complimentary access · Admin", robots: { index: false, follow: false } };

export default async function EndAccessPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  if (!STUDIO_ID_SHAPE.test(id)) notFound();
  const commercial = await loadStudioCommercial(id);
  const target = canEndAccess(commercial) ? await endingTarget(createAdminClient(), id) : null;
  const stop = !commercial ? "The agreement could not be read. Reload the page."
    : !canEndAccess(commercial) ? "This studio has no complimentary access that can end now. Its page shows why."
    : !target ? "No active owner has a confirmed sign-in address, so nobody can get the notice."
    : checkoutAllowedFor(process.env, target.ownerEmail) ? null : "This owner cannot choose a plan on this site yet. A notice can be sent only when they can.";
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <Link href={`/admin/studios/${id}`} className="text-sm text-fg-muted hover:text-fg">{target?.studioName ?? "Back to the studio"}</Link>
        <PageHeader className="mt-2" title="End complimentary access" description="The owner gets one email now. After the last day, new bookings and new charts stop. Records, export and visits booked before stay. Nothing is charged." />
      </div>
      {stop || !target ? <p role="status" className="text-sm">{stop}</p> : <EndAccessForm studioId={id} studioName={target.studioName} ownerEmail={target.ownerEmail} earliest={earliestLastDay(new Date(), target.timezone)} origin={getRequiredAppOrigin()} noAgreement={!commercial?.inForce} />}
    </div>
  );
}
