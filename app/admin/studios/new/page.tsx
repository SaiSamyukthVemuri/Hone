import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { EMPTY_FORM, offerFields } from "@/lib/commercial/offer";
import { loadDraft, loadStudioCommercial, ownersChoosePlans, paidOffersOpen } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { readReceptionistInvites } from "@/lib/team-seats/front-desk-rollout";
import { OfferWizard } from "../offer-wizard";
import { wizardZones } from "../wizard-zones";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "New studio · Admin",
  robots: { index: false, follow: false },
};

export default async function NewStudioPage({ searchParams }: { searchParams: Promise<{ draft?: string | string[]; like?: string | string[] }> }) {
  await requirePlatformAdmin();
  const { draft: asked, like } = await searchParams;
  const found = typeof asked === "string" && STUDIO_ID_SHAPE.test(asked) ? await loadDraft(asked) : null;
  if (found?.status === "created") redirect(`/admin/studios/${found.studioId}`);
  const draft = found?.status === "open" ? found.draft : null;
  const draftId = draft?.id ?? randomUUID();
  const other = !asked && typeof like === "string" && STUDIO_ID_SHAPE.test(like) ? await loadStudioCommercial(like) : null;
  const copied = other?.inForce ?? other?.open ?? null;

  return (
    <>
      {asked && !draft ? <p role="status" className="mb-4 rounded-md bg-warning-surface px-3 py-2 text-sm text-warning-fg">That draft is no longer there. This is a new one.</p> : null}
      {like && !asked ? <p role="status" className="mb-4 rounded-md bg-surface-sunken px-3 py-2 text-sm">{copied ? "Plan, team size and arrangement are copied from the other studio. Check them, and choose a new last free day if there is one." : "That offer could not be copied. Fill in the plan and the arrangement."}</p> : null}
      <OfferWizard
        title="New studio"
        mode={{ kind: "create", draftId, revision: draft?.revision ?? 0 }}
        initial={draft?.form ?? (copied ? { ...EMPTY_FORM, ...offerFields(copied), freeThrough: "" } : EMPTY_FORM)}
        origin={getRequiredAppOrigin()}
        zones={wizardZones()}
        planPage={ownersChoosePlans()}
        payable={await paidOffersOpen()}
        frontDesk={await readReceptionistInvites(draftId)}
      />
    </>
  );
}
