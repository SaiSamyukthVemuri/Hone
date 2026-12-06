"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitTokenRoute } from "@/lib/rate-limit/public";
import { runCheckMobileVerification, runStartMobileVerification } from "@/lib/waitlist/mobile-verification-flow";
import {
  confirmWaitlistReconsentCode,
  requestWaitlistReconsentCode,
  type ReconsentStepResult,
} from "@/lib/waitlist/sms-reconsent";
import { WAITLIST_SMS_RECONSENT_VERSION_FIELD } from "@/lib/waitlist/sms-reconsent-copy";
import { readReconsentStudio } from "./studio";

// HON-93 / 0428: the client's own two steps on a waitlist re-consent link. Both are rate limited per token before anything else, and the
// shared Verify flow adds its IP and per-entry gates, the studio allowlist and the 0427 pause before any code is sent.

export async function requestWaitlistTextsCodeAction(token: string, formData: FormData): Promise<ReconsentStepResult> {
  const h = await headers();
  const gate = await limitTokenRoute({ routeClass: "cancel_submit", token, headers: h });
  if (!gate.allowed) return { ok: false, reason: "rate_limited" };
  const db = createAdminClient();
  return requestWaitlistReconsentCode(
    { db, readStudio: readReconsentStudio(db), headers: h, now: new Date(), runStart: runStartMobileVerification },
    token,
    { ticked: formData.get("waitlist_sms_reconsent_checkbox") === "on", renderedVersion: formData.get(WAITLIST_SMS_RECONSENT_VERSION_FIELD) },
  );
}

export async function confirmWaitlistTextsAction(token: string, formData: FormData): Promise<ReconsentStepResult> {
  const h = await headers();
  const gate = await limitTokenRoute({ routeClass: "cancel_submit", token, headers: h });
  if (!gate.allowed) return { ok: false, reason: "rate_limited" };
  const db = createAdminClient();
  return confirmWaitlistReconsentCode(
    { db, readStudio: readReconsentStudio(db), headers: h, now: new Date(), runCheck: runCheckMobileVerification },
    token,
    {
      ticked: formData.get("waitlist_sms_reconsent_checkbox") === "on",
      renderedVersion: formData.get(WAITLIST_SMS_RECONSENT_VERSION_FIELD),
      code: formData.get("code"),
    },
  );
}
