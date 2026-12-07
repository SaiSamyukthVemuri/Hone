"use server";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitPractitionerClientEmail } from "@/lib/rate-limit/public";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { issueSmsConsentRequest, logSmsConsentRequestRefused } from "@/lib/sms/consent-request";

export type RequestSmsConsentResult = { ok: true } | { ok: false; error: string };

// HON-93 "Request text consent": emails the client a signed, expiring link to agree to the CURRENT text wording themselves. It records
// nothing: only the client's own submit on that link writes consent (app/text-consent/[token]). Studio-scoped and rate-limited like
// "Send portal link".
// Attached directly to the card's <form action> through useActionState, so the browser's own post reaches it without JS
// (tests/source-guards/form-actions-stay-server-actions.test.ts).
export async function requestSmsConsentFormAction(_prev: RequestSmsConsentResult | null, formData: FormData): Promise<RequestSmsConsentResult> {
  const clientId = String(formData.get("client_id") ?? "").trim();
  if (!clientId) return { ok: false, error: "Missing client." };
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
