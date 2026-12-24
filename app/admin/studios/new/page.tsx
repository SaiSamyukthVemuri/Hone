import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { EMPTY_FORM } from "@/lib/commercial/offer";
import { loadDraft, ownersChoosePlans } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { readReceptionistInvites } from "@/lib/team-seats/front-desk-rollout";
import { OfferWizard } from "../offer-wizard";
import { wizardZones } from "../wizard-zones";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "New studio · Admin",
  robots: { index: false, follow: false },
};

export default async function NewStudioPage({ searchParams }: { searchParams: Promise<{ draft?: string | string[] }> }) {
  await requirePlatformAdmin();
  const { draft: asked } = await searchParams;
  const found = typeof asked === "string" && STUDIO_ID_SHAPE.test(asked) ? await loadDraft(asked) : null;
  if (found?.status === "created") redirect(`/admin/studios/${found.studioId}`);
  const draft = found?.status === "open" ? found.draft : null;
  const draftId = draft?.id ?? randomUUID();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="New studio" description="Set up the studio, agree on the terms and send one invitation. The owner does the rest." />
      {asked && !draft ? <p role="status" className="max-w-3xl rounded-md bg-warning-surface px-3 py-2 text-sm text-warning-fg">That draft is no longer there. This is a new one.</p> : null}
      <OfferWizard
        mode={{ kind: "create", draftId, revision: draft?.revision ?? 0 }}
        initial={draft?.form ?? EMPTY_FORM}
        origin={getRequiredAppOrigin()}
        zones={wizardZones()}
        planPage={ownersChoosePlans()}
        frontDesk={await readReceptionistInvites(draftId)}
      />
    </div>
  );
}
