"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { limitTokenRoute } from "@/lib/rate-limit/public";
import { runCheckMobileVerification, runStartMobileVerification } from "@/lib/waitlist/mobile-verification-flow";
import {
  chooseWaitlistEmailOnly,
  confirmWaitlistReconsentCode,
  requestWaitlistReconsentCode,
  type ReconsentStepResult,
} from "@/lib/waitlist/sms-reconsent";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { formatSmsSenderNumber } from "@/lib/sms/sender-display";
import {
  WAITLIST_SMS_RECONSENT_SENDER_FIELD,
  WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD,
  WAITLIST_SMS_RECONSENT_VERSION_FIELD,
} from "@/lib/waitlist/sms-reconsent-copy";
import { readReconsentStudio } from "./studio";


type TextFormError = Extract<ReconsentStepResult, { ok: false }>["reason"] | "email_failed";

export type WaitlistTextsFormState =
  | { step: "agree"; error?: TextFormError }
  | { step: "code"; senderNumber: string; senderProof: string; error?: TextFormError }
  | { step: "done"; senderNumber: string }
  | { step: "email_only" };

export async function submitWaitlistTextsAction(
  token: string,
  previous: WaitlistTextsFormState,
  formData: FormData,
): Promise<WaitlistTextsFormState> {
  const intent = formData.get("intent");
  if (intent !== "request" && intent !== "confirm" && intent !== "email_only") {
    return { step: "agree", error: "failed" };
  }
  const h = await headers();
  const gate = await limitTokenRoute({ routeClass: "cancel_submit", token, headers: h });
  const agreement = {
    ticked: formData.get("waitlist_sms_reconsent_checkbox") === "on",
    renderedVersion: formData.get(WAITLIST_SMS_RECONSENT_VERSION_FIELD),
  };
  if (intent === "email_only") {
    const step = previous?.step === "code" ? previous : { step: "agree" as const };
    if (!gate.allowed) return { ...step, error: "email_failed" };
    const db = createAdminClient();
    const outcome = await chooseWaitlistEmailOnly({ db, readStudio: readReconsentStudio(db), now: new Date() }, token, agreement);
    if (outcome.ok) return { step: "email_only" };
    const error = outcome.reason === "stale_page" ? "stale_page" : "email_failed";
    return { ...step, error };
  }

  const renderedSender = formData.get(WAITLIST_SMS_RECONSENT_SENDER_FIELD);
  const senderProof = formData.get(WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD);
  if (typeof renderedSender !== "string" || typeof senderProof !== "string") return { step: "agree", error: "stale_page" };
  const sender = renderedSender.length < 24 ? normalizePhoneForSms(renderedSender) : null;
  if (!sender || formatSmsSenderNumber(sender) !== renderedSender) return { step: "agree", error: "stale_page" };
  const codeStep = { step: "code", senderNumber: renderedSender, senderProof } as const;
  if (!gate.allowed) {
    return intent === "confirm" ? { ...codeStep, error: "rate_limited" } : { step: "agree", error: "rate_limited" };
  }

  const db = createAdminClient();
  const deps = { db, readStudio: readReconsentStudio(db), headers: h, now: new Date() };
  const senderAgreement = { ...agreement, renderedSender, senderProof };
  if (intent === "request") {
    const outcome = await requestWaitlistReconsentCode({ ...deps, runStart: runStartMobileVerification }, token, senderAgreement);
    return outcome.ok ? codeStep : { step: "agree", error: outcome.reason };
  }
  const outcome = await confirmWaitlistReconsentCode({ ...deps, runCheck: runCheckMobileVerification }, token, {
    ...senderAgreement,
    code: formData.get("code"),
  });
  if (outcome.ok) return { step: "done", senderNumber: renderedSender };
  return outcome.reason === "stale_page" ? { step: "agree", error: outcome.reason } : { ...codeStep, error: outcome.reason };
}
