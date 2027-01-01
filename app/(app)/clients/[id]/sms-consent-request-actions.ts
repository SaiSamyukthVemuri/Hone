"use server";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitPractitionerClientEmail } from "@/lib/rate-limit/public";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { issueSmsConsentRequest, logSmsConsentRequestRefused } from "@/lib/sms/consent-request";

export type RequestSmsConsentResult = { ok: true } | { ok: false; error: string };

export async function requestSmsConsentFormAction(_prev: RequestSmsConsentResult | null, formData: FormData): Promise<RequestSmsConsentResult> {
  const clientId = String(formData.get("client_id") ?? "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clientId)) return { ok: false, error: "Missing client." };
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const now = new Date();
  if (!practitioner.active) {
    logSmsConsentRequestRefused({ studioId: studio.id, clientId, requesterId: practitioner.id, reason: "inactive", now });
    return { ok: false, error: "Inactive practitioners cannot send requests." };
  }
  const rl = await limitPractitionerClientEmail({ action: "sms_consent_request", practitionerId: practitioner.id, clientId });
  if (!rl.allowed) {
    logSmsConsentRequestRefused({ studioId: studio.id, clientId, requesterId: practitioner.id, reason: "rate_limited", now });
    return { ok: false, error: "Too many requests sent to this client recently. Please try again later." };
  }
  return issueSmsConsentRequest(createAdminClient(), {
    studio,
    clientId,
    requesterId: practitioner.id,
    now,
    send: (m) => sendEmailSafely(m),
  });
}
