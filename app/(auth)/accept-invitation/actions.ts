"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { clearSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isDeskEnabled } from "@/lib/desk/flag";
import { openStudio } from "@/lib/studio/open-studio";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { scheduleOwnerSignupAlerts } from "@/lib/platform-alerts/signup-alert-server";
import { readOwnerOffers } from "@/lib/commercial/owner-offers";
import { HONE_CONTACT } from "@/lib/commercial/statement";
import { CURRENT_POLICY_HEADERS, databaseSavesCurrentPolicy, policyConsentGiven } from "@/lib/legal/policy-acceptance";
import { isInvitationId, isMissingFunction, loadInvitationChoices } from "@/lib/auth/invitation-choices";

export type AcceptState = { error: string } | null;

type AcceptResult = { status?: string; choose_studio?: boolean; role?: string };

const CONSENT_REQUIRED =
  "Please confirm you agree to the current Terms of Service and Privacy Policy.";
const GENERIC_FAILURE = "Something went wrong. Please try again.";
const CHOOSER_UNAVAILABLE =
  "We couldn't load your invitations. Please contact the studio or Hone support.";
const NO_LONGER_AVAILABLE =
  "This invitation is no longer available. Choose another, or ask the studio to send a new one.";
const AGREEMENT_FIRST = "This studio has an agreement to read first. Refresh this page to see it.";
const EXPIRED = "This invitation has expired. Ask the studio to send a new one.";

const POLICY_CHANGED =
  "Hone's Terms of Service or Privacy Policy changed after you opened this page. Refresh the page, read the current version, then confirm again.";
const POLICY_NOT_SAVED = "Nothing was saved, because Hone can't record your agreement right now. Please try again in a few minutes.";

function consentRefusal(formData: FormData, required = CONSENT_REQUIRED): AcceptState {
  const consent = formData.get("consent");
  if (policyConsentGiven(consent)) return null;
  return { error: consent ? POLICY_CHANGED : required };
}

async function finishAcceptance(res: AcceptResult, userId: string, formData: FormData): Promise<never> {
  scheduleOwnerSignupAlerts(userId);

  if (res.role === "receptionist" && isDeskEnabled()) {
    if (res.choose_studio === true) {
      await clearSelectedStudioId();
      redirect("/desk/choose");
    }
    redirect("/desk");
  }

  if (res.choose_studio === true) {
    await clearSelectedStudioId();
  }
  const studio = formData.get("studio");
  redirect(typeof studio === "string" ? await openStudio(await createClient(), userId, studio) : "/dashboard");
}

export async function acceptInvitationAction(
  _prev: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  const refusal = consentRefusal(formData);
  if (refusal) return refusal;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient(CURRENT_POLICY_HEADERS);
  if (!(await databaseSavesCurrentPolicy(admin))) return { error: POLICY_NOT_SAVED };
  const { data: rec, error } = await admin.rpc(
    "admin_accept_pending_invitation",
    { p_user_id: user.id },
  );
  if (error) {
    return { error: error.code === "HN010" ? AGREEMENT_FIRST : GENERIC_FAILURE };
  }

  const res = (rec && typeof rec === "object" ? rec : {}) as AcceptResult;

  if (res.status === "conflict") redirect("/no-access?reason=invite-conflict");
  if (res.status === "ambiguous") redirect("/accept-invitation");
  if (res.status === "no_invitation") redirect("/no-access");

  if (res.status !== "linked" && res.status !== "already_linked") {
    return { error: GENERIC_FAILURE };
  }

  return finishAcceptance(res, user.id, formData);
}

// Security: the id must be the session user's own; the command re-checks address and expiry.
export async function acceptChosenInvitationAction(
  _prev: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  const refusal = consentRefusal(formData);
  if (refusal) return refusal;
  const invitationId = formData.get("invitation_id");
  if (!isInvitationId(invitationId)) return { error: "Choose the studio you want to join." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const own = await loadInvitationChoices(supabase);
  if (own.status !== "ok") return { error: CHOOSER_UNAVAILABLE };
  if (!own.choices.some((c) => c.id === invitationId)) return { error: NO_LONGER_AVAILABLE };

  const admin = createAdminClient(CURRENT_POLICY_HEADERS);
  if (!(await databaseSavesCurrentPolicy(admin))) return { error: POLICY_NOT_SAVED };
  const { data: rec, error } = await admin.rpc("admin_accept_pending_invitation", {
    p_user_id: user.id,
    p_invitation_id: invitationId,
  });
  if (error) {
    if (error.code === "HN010") return { error: AGREEMENT_FIRST };
    return { error: isMissingFunction(error) ? CHOOSER_UNAVAILABLE : GENERIC_FAILURE };
  }

  const res = (rec && typeof rec === "object" ? rec : {}) as AcceptResult;

  if (res.status === "conflict") redirect("/no-access?reason=invite-conflict");
  if (res.status === "expired") return { error: EXPIRED };
  if (res.status === "no_invitation") return { error: NO_LONGER_AVAILABLE };
  if (res.status !== "linked" && res.status !== "already_linked") {
    return { error: GENERIC_FAILURE };
  }

  return finishAcceptance(res, user.id, formData);
}

const OFFER_CHANGED = "Hone changed this agreement after you opened it. Refresh this page to read the new one.";
const OFFER_CLOSED = `This invitation can no longer be accepted. Write to ${HONE_CONTACT} for a new one.`;

// Security: only the session user's own open offer, in the version on screen. The command checks again.
export async function acceptOfferAction(_prev: AcceptState, formData: FormData): Promise<AcceptState> {
  const refusal = consentRefusal(formData, "Please confirm that you accept the agreement, the Terms of Service and the Privacy Policy.");
  if (refusal) return refusal;
  const agreementId = formData.get("agreement_id");
  const studio = formData.get("studio");
  if (!isInvitationId(agreementId) || typeof studio !== "string" || !STUDIO_ID_SHAPE.test(studio)) return { error: GENERIC_FAILURE };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const offers = await readOwnerOffers(supabase);
  if (offers === null) return { error: GENERIC_FAILURE };
  const own = offers.find((offer) => offer.studioId === studio);
  if (own?.status === "accepted") redirect(await openStudio(supabase, user.id, studio));
  if (own?.status !== "open") return { error: OFFER_CLOSED };
  if (own.agreementId !== agreementId) return { error: OFFER_CHANGED };

  const admin = createAdminClient(CURRENT_POLICY_HEADERS);
  if (!(await databaseSavesCurrentPolicy(admin))) return { error: POLICY_NOT_SAVED };
  const { data, error } = await admin.rpc("accept_studio_offer", { p_user: user.id, p_agreement: agreementId });
  const status = (data as AcceptResult | null)?.status;
  if (error || !status) return { error: GENERIC_FAILURE };
  if (status === "accepted") return finishAcceptance({ ...(data as AcceptResult), role: "owner" }, user.id, formData);
  if (status === "changed") return { error: OFFER_CHANGED };
  if (status === "expired" || status === "withdrawn" || status === "none") return { error: OFFER_CLOSED };
  redirect("/no-access?reason=invite-conflict");
}
