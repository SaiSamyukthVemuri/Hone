"use server";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitPractitionerClientEmail } from "@/lib/rate-limit/public";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { issueSmsConsentRequest } from "@/lib/sms/consent-request";

export type RequestSmsConsentResult = { ok: true } | { ok: false; error: string };

// HON-93 "Request text consent": emails the client a signed, expiring link to agree to the CURRENT text wording themselves. It records
// nothing: only the client's own submit on that link writes consent (app/text-consent/[token]). Studio-scoped and rate-limited like
// "Send portal link".
export async function requestSmsConsentAction(formData: FormData): Promise<RequestSmsConsentResult> {
  const clientId = String(formData.get("client_id") ?? "").trim();
  if (!clientId) return { ok: false, error: "Missing client." };
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false, error: "Inactive practitioners cannot send requests." };
  const rl = await limitPractitionerClientEmail({ action: "sms_consent_request", practitionerId: practitioner.id, clientId });
  if (!rl.allowed) return { ok: false, error: "Too many requests sent to this client recently. Please try again later." };
  return issueSmsConsentRequest(createAdminClient(), {
    studio,
    clientId,
    now: new Date(),
    send: (m) => sendEmailSafely(m),
  });
}
