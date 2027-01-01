"use server";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { revalidatePath } from "next/cache";

import { todayInTz } from "@/lib/booking/tz";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { isSupportedSmsDestination, SMS_CA_US_ONLY } from "@/lib/sms/phone";
import { normalizePhoneForSms } from "@/lib/sms/twilio";
import {
  OWNER_ATTESTATION_NEEDS_CLIENT_OPT_IN,
  PRACTITIONER_CONSENT_FIELDS,
  parsePractitionerSmsConsentInput,
} from "@/lib/waitlist/prospect-sms-consent";


export type WaitlistConsentActionResult = { ok: true; notice?: string } | { ok: false; message: string };

type RecordConsentResult =
  | "recorded"
  | "already_consented"
  | "opted_out"
  | "no_phone"
  | "not_active"
  | "not_found"
  | "not_owner"
  | "not_a_member"
  | "invalid_input";

const OWNER_ONLY = "Only the studio owner can record SMS consent.";
const CHECK_FAILED =
  "Couldn't check this number against opt-outs. Nothing was recorded. Please try again.";
const NOT_TEXTABLE = "The number on file can't receive texts, so consent can't be recorded.";
const NOT_CA_US = `${SMS_CA_US_ONLY} The number on file is not one, so consent can't be recorded.`;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REFUSALS: Readonly<Record<Exclude<RecordConsentResult, "recorded">, string>> = {
  already_consented:
    "This person already has SMS consent on record. Nothing was changed: existing consent is never replaced.",
  opted_out: "This person replied STOP. Consent can't be recorded for them.",
  no_phone: "There's no mobile number on file for this person, so consent can't be recorded.",
  not_active: "This person is no longer on the waitlist.",
  not_found: "That person is no longer on this studio's waitlist.",
  not_owner: OWNER_ONLY,
  not_a_member: OWNER_ONLY,
  invalid_input: "Check the evidence and the consent date, then try again.",
};

function logRefusal(studioId: string, outcome: string): void {
  console.error(
    JSON.stringify({
      event: "waitlist_sms_consent_record_failed",
      studioId,
      outcome,
      timestamp: new Date().toISOString(),
    }),
  );
}

export async function recordProspectSmsConsentAction(
  formData: FormData,
): Promise<WaitlistConsentActionResult> {
  let studioId: string;
  let actorUserId: string;
  let timezone: string | null;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") return { ok: false, message: OWNER_ONLY };
    if (!practitioner.user_id) return { ok: false, message: OWNER_ONLY };
    studioId = studio.id;
    actorUserId = practitioner.user_id;
    timezone =
      typeof (studio as { timezone?: unknown }).timezone === "string"
        ? (studio as { timezone: string }).timezone
        : null;
  } catch {
    return { ok: false, message: "We couldn't confirm your studio just now. Please try again." };
  }

  const entryIdRaw = formData.get("entry_id");
  const entryId = typeof entryIdRaw === "string" ? entryIdRaw.trim() : "";
  if (!UUID_SHAPE.test(entryId)) return { ok: false, message: "Missing waitlist entry." };

  const parsed = parsePractitionerSmsConsentInput(
    {
      attest: formData.get(PRACTITIONER_CONSENT_FIELDS.attest),
      evidence: formData.get(PRACTITIONER_CONSENT_FIELDS.evidence),
      dateKnown: formData.get(PRACTITIONER_CONSENT_FIELDS.dateKnown),
      givenOn: formData.get(PRACTITIONER_CONSENT_FIELDS.givenOn),
    },
    todayInTz(timezone ?? "UTC"),
  );
  if (!parsed.ok) return { ok: false, message: parsed.message };

  let phone: string | null;
  try {
    const session = await createClient();
    const { data: entry, error: entryError } = await session
      .from("new_client_waitlist_entries")
      .select("phone")
      .eq("id", entryId)
      .eq("studio_id", studioId)
      .maybeSingle();
    if (entryError) throw entryError;
    phone = (entry as { phone: string | null } | null)?.phone ?? null;
  } catch {
    logRefusal(studioId, "entry_read_failed");
    return { ok: false, message: CHECK_FAILED };
  }

  const e164 = phone ? normalizePhoneForSms(phone) : null;
  if (phone && e164 === null) {
    logRefusal(studioId, "phone_not_textable");
    return { ok: false, message: NOT_TEXTABLE };
  }
  if (e164 !== null && !isSupportedSmsDestination(e164)) {
    logRefusal(studioId, "phone_outside_ca_us");
    return { ok: false, message: NOT_CA_US };
  }

  const admin = createAdminClient();
  if (phone) {
    const suppression = await lookupPhoneWideSuppression(admin, phone);
    if (!suppression.ok) {
      logRefusal(studioId, "suppression_read_failed");
      return { ok: false, message: CHECK_FAILED };
    }
    if (suppression.suppressed) {
      logRefusal(studioId, "phone_suppressed");
      return {
        ok: false,
        message: "This number replied STOP to Hone texts. Consent can't be recorded for it.",
      };
    }
  }

  const { data, error } = await admin.rpc("record_waitlist_sms_consent_by_practitioner", {
    p_studio_id: studioId,
    p_entry_id: entryId,
    p_actor_user_id: actorUserId,
    p_scope: parsed.value.scope,
    p_evidence_ref: parsed.value.evidenceRef,
    p_consent_date_known: parsed.value.consentDateKnown,
    p_consent_given_on: parsed.value.consentGivenOn,
  });

  if (error || data !== "recorded") {
    const outcome = error?.code ?? (typeof data === "string" ? data : "unknown");
    logRefusal(studioId, outcome);
    const known =
      typeof data === "string" && data in REFUSALS
        ? REFUSALS[data as Exclude<RecordConsentResult, "recorded">]
        : undefined;
    return { ok: false, message: known ?? "Couldn't record that consent. Please try again." };
  }

  revalidatePath(WAITLIST_PATH);
  return { ok: true, notice: OWNER_ATTESTATION_NEEDS_CLIENT_OPT_IN };
}

export async function recordProspectSmsConsentFormAction(
  _prev: WaitlistConsentActionResult | null,
  formData: FormData,
): Promise<WaitlistConsentActionResult> {
  return recordProspectSmsConsentAction(formData);
}
