"use server";

import { revalidatePath } from "next/cache";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { confirmAppointmentChangeConsent, withdrawAppointmentChangeConsent } from "@/lib/sms/appointment-change";
import { appointmentChangeContact, appointmentChangeSession } from "@/lib/sms/appointment-change-portal";
import { validDigest } from "@/lib/sms/appointment-change-route";
import { createAdminClient } from "@/lib/supabase/admin-server";

type Decision = { action: "agree"; revision: string; version: string; wording: string; accepted: boolean }
  | { action: "withdraw"; revision: string };

export async function setAppointmentChangeConsent(decision: Decision): Promise<ActionResult> {
  const access = await requirePortalSessionForAction("Please sign in again.");
  if (!access.ok) return actionFailed(access.error);
  const stale = actionFailed("Reload the page to review your current choices.");
  if (!decision || !validDigest(decision.revision) ||
      (decision.action !== "withdraw" && (decision.action !== "agree" || decision.accepted !== true))) return stale;
  const uncertain = actionFailed("We couldn’t confirm your choice. Reload the page before trying again.");
  try {
    const admin = createAdminClient();
    const { session } = access;
    if (decision.action === "withdraw") {
      const saved = await withdrawAppointmentChangeConsent(admin, appointmentChangeSession(session), decision.revision);
      if (!saved) return uncertain;
    } else {
      const scope = await appointmentChangeContact(admin, session);
      if (!scope) return stale;
      if (!await confirmAppointmentChangeConsent(admin, scope, decision)) return uncertain;
    }
    revalidatePath("/portal");
    return ACTION_OK;
  } catch {
    return uncertain;
  }
}
