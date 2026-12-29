"use server";

import { submissionId } from "@/lib/actions/submission";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitPractitionerClientEmail } from "@/lib/rate-limit/public";
import { issuePortalMagicLink } from "@/lib/portal/magic-link";
import { logPortalAccessEvent } from "@/lib/portal/access-events";

export type SendPortalLinkResult = { ok: true } | { ok: false; error: string };

export async function sendPortalLinkAction(
  formData: FormData,
): Promise<SendPortalLinkResult> {
  const clientId = String(formData.get("client_id") ?? "").trim();
  if (!clientId) return { ok: false, error: "Missing client." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot send portal links." };
  }

  const admin = createAdminClient();

  const rl = await limitPractitionerClientEmail({
    action: "portal_link",
    practitionerId: practitioner.id,
    clientId,
  });
  if (!rl.allowed) {
    await logPortalAccessEvent(admin, {
      studioId: studio.id,
      clientId,
      practitionerId: practitioner.id,
      eventType: "portal_link_rate_limited",
      channel: "email",
      metadata: { retry_after_seconds: rl.retryAfterSeconds ?? 0 },
    });
    return {
      ok: false,
      error: "Too many portal links sent to this client recently. Please try again later.",
    };
  }

  const { data: client, error } = await admin
    .from("clients")
    .select("id, email")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (error || !client) return { ok: false, error: "Client not found in your studio." };
  if (!client.email) {
    return {
      ok: false,
      error: "This client has no email on file. Add one to send a portal link.",
    };
  }

  const result = await issuePortalMagicLink(admin, {
    submissionId: submissionId(formData, "portal-link", studio.id, practitioner.id),
    studioId: studio.id,
    clientId: client.id,
    email: client.email,
    studioName: studio.name,
  });
  if (!result.ok) return { ok: false, error: result.error };

  await logPortalAccessEvent(admin, {
    studioId: studio.id,
    clientId: client.id,
    practitionerId: practitioner.id,
    eventType: "portal_link_sent",
    channel: "email",
  });
  return { ok: true };
}
