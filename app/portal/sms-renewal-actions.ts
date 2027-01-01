"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { readPortalSmsRenewal, RENEWAL_CLIENT_COLUMNS, type RenewalClient } from "@/lib/portal/sms-renewal";
import { smsConsentWording } from "@/lib/sms/appointment-sms-copy";
import { confirmPersonalRenewal } from "@/lib/sms/personal-renewal";
import { createAdminClient } from "@/lib/supabase/admin-server";

export async function renewAppointmentTexts(proof: string, agreed: boolean): Promise<ActionResult> {
  const access = await requirePortalSessionForAction("Please sign in again.");
  if (!access.ok) return actionFailed(access.error);
  if (agreed !== true) return actionFailed("Tick the box if you want to renew your agreement.");
  const stale = actionFailed("This agreement is no longer available. Reload to review your current choices.");
  if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return stale;
  const { session } = access;
  const uncertain = actionFailed("We couldn’t confirm your agreement. Reload to check before trying again.");
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("clients").select(RENEWAL_CLIENT_COLUMNS)
      .eq("studio_id", session.studioId).eq("id", session.clientId).is("archived_at", null).maybeSingle<RenewalClient>();
    if (error || !data) return stale;
    const current = await readPortalSmsRenewal(admin, session, data);
    if (!current || current.offer.proof !== proof) return stale;
    const recorded = await confirmPersonalRenewal(admin, {
      ...current.scope,
      source: "client_portal",
      sessionId: session.id,
      wordingText: smsConsentWording(current.offer.text),
      wordingVersion: current.offer.text.version,
    });
    if (!recorded) return uncertain;
    after(() => {
      revalidatePath("/portal");
      revalidatePath(`/clients/${session.clientId}`);
    });
    return ACTION_OK;
  } catch {
    return uncertain;
  }
}
