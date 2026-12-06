"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitTokenRoute, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { recordSmsConsent } from "@/lib/sms/consent-ledger-store";
import { confirmSmsConsentRequest } from "@/lib/sms/consent-request";
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD } from "@/lib/sms/appointment-sms-copy";

export type ConfirmTextConsentResult = { ok: true } | { ok: false; error: string };

// HON-93: the CLIENT's own agreement, from the link their studio sent. Records the current wording with source practitioner_requested
// (0426), only when the client ticked the box on this page.
// Attached directly to the page's <form action> through useActionState, so it works before hydration and without JS
// (tests/source-guards/form-actions-stay-server-actions.test.ts). The token rides in a hidden field.
export async function confirmTextConsentFormAction(_prev: ConfirmTextConsentResult | null, formData: FormData): Promise<ConfirmTextConsentResult> {
  const token = String(formData.get("token") ?? "");
  const gate = await limitTokenRoute({ routeClass: "cancel_submit", token, headers: await headers() });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };
  return confirmSmsConsentRequest(
    createAdminClient(),
    token,
    { ticked: formData.get("sms_consent_checkbox") === "on", renderedVersion: formData.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD) },
    new Date(),
    recordSmsConsent,
  );
}
