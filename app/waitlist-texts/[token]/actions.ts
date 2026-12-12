"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitTokenRoute } from "@/lib/rate-limit/public";
import { runCheckMobileVerification, runStartMobileVerification } from "@/lib/waitlist/mobile-verification-flow";
import {
  chooseWaitlistEmailOnly,
  confirmWaitlistReconsentCode,
  requestWaitlistReconsentCode,
  type EmailOnlyStepResult,
  type ReconsentStepResult,
} from "@/lib/waitlist/sms-reconsent";
import { WAITLIST_SMS_RECONSENT_SENDER_FIELD, WAITLIST_SMS_RECONSENT_VERSION_FIELD } from "@/lib/waitlist/sms-reconsent-copy";
import { readReconsentStudio } from "./studio";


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
      renderedSender: formData.get(WAITLIST_SMS_RECONSENT_SENDER_FIELD),
      code: formData.get("code"),
    },
  );
}

export async function chooseWaitlistEmailOnlyAction(token: string, formData: FormData): Promise<EmailOnlyStepResult> {
  const h = await headers();
  const gate = await limitTokenRoute({ routeClass: "cancel_submit", token, headers: h });
  if (!gate.allowed) return { ok: false, reason: "failed" };
  const db = createAdminClient();
  return chooseWaitlistEmailOnly({ db, readStudio: readReconsentStudio(db), now: new Date() }, token, {
    renderedVersion: formData.get(WAITLIST_SMS_RECONSENT_VERSION_FIELD),
  });
}
