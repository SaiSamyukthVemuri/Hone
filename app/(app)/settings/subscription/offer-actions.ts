"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { applyOfferPrice } from "@/lib/commercial/offer-price";
import { closeOpenCheckouts } from "@/lib/commercial/open-checkouts";
import { readNewOffer } from "@/lib/commercial/new-offer";
import { HONE_CONTACT } from "@/lib/commercial/statement";
import { parsePlanKey } from "@/lib/subscriptions/plans";
import { policyConsentGiven } from "@/lib/subscriptions/policy-consent";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export type OfferState = { error: string } | null;
const FAILED = "Something went wrong and nothing changed. Please try again.";
const STILL_OPEN = "Hone could not close a payment page that is still open for this studio, so nothing changed. Please try again.";
const PAYING = "A payment for this studio is being confirmed, so nothing changed. Refresh this page in a few minutes.";
const CHANGED = "Hone changed or withdrew this offer after you opened it. Refresh this page.";
const page = "/settings/subscription";

// Security: only an active owner of this studio, for the version on the screen. The command checks it again.
export async function acceptNewOfferAction(studioId: string, agreementId: string, _before: OfferState, form: FormData): Promise<OfferState> {
  if (!policyConsentGiven(form.get("consent"))) return { error: "Please confirm that you accept the agreement, the Terms of Service and the Privacy Policy." };
  const { studio, practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner" || studio.id !== studioId) return { error: "Only an owner of this studio can accept this offer. Refresh this page." };
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) redirect("/login");
  const waiting = await readNewOffer(studio.id).catch(() => null);
  if (!waiting) return { error: FAILED };
  if (waiting.offer?.agreementId !== agreementId) return { error: CHANGED };

  const admin = createAdminClient();
  const closing = waiting.running ? "closed" : await closeOpenCheckouts(admin, studio.id);
  if (closing !== "closed") return { error: closing === "paying" ? PAYING : STILL_OPEN };
  const { data, error } = await admin.rpc("accept_current_offer", { p_user: user.id, p_studio: studio.id, p_agreement: agreementId });
  const answer = data as { status?: string; plan?: string; arrangement?: string; subscription?: string | null } | null;
  if (error || !answer) return { error: FAILED };
  if (answer.status === "team_too_big") return { error: `Your team does not fit this plan. Change your team in Settings, Team, or write to ${HONE_CONTACT}.` };
  if (answer.status !== "accepted") return { error: CHANGED };
  if (!answer.subscription) await closeOpenCheckouts(admin, studio.id);
  let landing = "/dashboard";
  if (answer.subscription) landing = page + "?notice=" + ((await applyOfferPrice(admin, studio.id)) === "applied" ? "offer" : "offer-waiting");
  else if (waiting.offer.paid) landing = page + "?plan=" + (parsePlanKey(answer.plan) ?? waiting.offer.plan);
  revalidatePath("/", "layout");
  redirect(landing);
}
