
import type { SuppressionCandidate } from "@/lib/sms/suppression";
import type { WaitlistCommitPoint } from "@/lib/waitlist/join-profile";

export const SMS_OPERATIONAL_CONSENT_FIELD = "sms_operational_consent";

export const SMS_OPERATIONAL_CONSENT_TEXT_VERSION = "waitlist_sms_operational_v1";

export const SMS_OPERATIONAL_CONSENT_LABEL =
  "Text me about this waitlist and any appointment offered from it. Reply STOP at any time to opt out.";

export const SMS_OPERATIONAL_CONSENT_DECLINED_NOTE =
  "We'll email you instead. Your place on the waitlist is the same either way.";

export const SMS_JOIN_CONSENT_TEXT_VERSION = "waitlist_sms_operational_v2";

export const SMS_JOIN_CONSENT_QUESTION =
  "May we text you about joining this waitlist and any appointment offered from it? Reply STOP at any time to opt out.";

export const SMS_CONSENT_WORDING_BY_VERSION = {
  [SMS_OPERATIONAL_CONSENT_TEXT_VERSION]: SMS_OPERATIONAL_CONSENT_LABEL,
  [SMS_JOIN_CONSENT_TEXT_VERSION]: SMS_JOIN_CONSENT_QUESTION,
} as const;

export const SMS_CONSENT_SOURCES = [
  "public_form",
  "practitioner",
  "prospect_link",
] as const;

export type SmsConsentSource = (typeof SMS_CONSENT_SOURCES)[number];

export function isSmsConsentSource(value: unknown): value is SmsConsentSource {
  return (
    typeof value === "string" &&
    (SMS_CONSENT_SOURCES as ReadonlyArray<string>).includes(value)
  );
}

export function parseSmsOperationalConsent(
  value: FormDataEntryValue | null | undefined,
): boolean {
  return value === "true" || value === "on";
}

export type ProspectSmsConsentRecord = {
  sms_consent_at: string | null;
  sms_consent_source: SmsConsentSource | null;
  sms_consent_text_version: string | null;
};

export const NO_SMS_CONSENT: ProspectSmsConsentRecord = {
  sms_consent_at: null,
  sms_consent_source: null,
  sms_consent_text_version: null,
};

export const SMS_OPT_OUT_SOURCES = ["twilio_stop", "practitioner"] as const;

export type SmsOptOutSource = (typeof SMS_OPT_OUT_SOURCES)[number];

export type ProspectSmsState = ProspectSmsConsentRecord & {
  sms_opted_out_at: string | null;
  sms_opt_out_source: SmsOptOutSource | null;
  mobile_verified_at: string | null;
};

export const NO_SMS_STATE: ProspectSmsState = {
  ...NO_SMS_CONSENT,
  sms_opted_out_at: null,
  sms_opt_out_source: null,
  mobile_verified_at: null,
};

export function prospectSuppressionCandidate(entry: {
  id: string;
  studio_id: string;
  mobile: string | null;
  sms_opted_out_at: string | null;
}): SuppressionCandidate {
  return {
    id: entry.id,
    studio_id: entry.studio_id,
    phone: entry.mobile,
    sms_opted_out_at: entry.sms_opted_out_at,
  };
}

export function buildProspectSmsConsentRecord(input: {
  consented: boolean;
  source: SmsConsentSource;
  consentedAt: string;
  commitPoint: WaitlistCommitPoint;
}): ProspectSmsConsentRecord {
  if (!input.consented) return { ...NO_SMS_CONSENT };
  if (input.commitPoint !== "durable_record") return { ...NO_SMS_CONSENT };
  return {
    sms_consent_at: input.consentedAt,
    sms_consent_source: input.source,
    sms_consent_text_version: SMS_OPERATIONAL_CONSENT_TEXT_VERSION,
  };
}

export function prospectMayReceiveSms(record: {
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  mobile_verified_at?: string | null;
}): boolean {
  if (record.sms_opted_out_at) return false;
  return Boolean(record.sms_consent_at);
}

export function waitlistSmsEligibilitySkip(record: {
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  mobile_verified_at?: string | null;
}): "opted_out" | "no_consent" | null {
  if (record.sms_consent_at && record.sms_opted_out_at) return null;
  if (prospectMayReceiveSms(record)) return null;
  if (record.sms_opted_out_at) return "opted_out";
  return "no_consent";
}


export const SMS_CONSENT_ANSWER_FIELD = "sms_consent_answer";
export const SMS_CONSENT_ANSWER_YES = "yes";
export const SMS_CONSENT_ANSWER_NO = "no";

export function parseSmsConsentAnswer(
  value: FormDataEntryValue | null | undefined,
): boolean | null {
  if (value === SMS_CONSENT_ANSWER_YES) return true;
  if (value === SMS_CONSENT_ANSWER_NO) return false;
  return null;
}

export const PRACTITIONER_SMS_CONSENT_SCOPES = ["waitlist_operational"] as const;
export type PractitionerSmsConsentScope = (typeof PRACTITIONER_SMS_CONSENT_SCOPES)[number];
export const PRACTITIONER_SMS_CONSENT_SCOPE: PractitionerSmsConsentScope = "waitlist_operational";

export const PRACTITIONER_SMS_CONSENT_SCOPE_TEXT =
  "texts about this waitlist and any appointment offered from it";

export const SMS_CONSENT_EVIDENCE_MIN = 3;
export const SMS_CONSENT_EVIDENCE_MAX = 200;
export const SMS_CONSENT_EARLIEST_DAY = "2000-01-01";

export const PRACTITIONER_CONSENT_FIELDS = {
  attest: "sms_consent_attest",
  evidence: "sms_consent_evidence_ref",
  dateKnown: "sms_consent_date_known",
  givenOn: "sms_consent_given_on",
} as const;

export type PractitionerSmsConsentInput = {
  scope: PractitionerSmsConsentScope;
  evidenceRef: string;
  consentDateKnown: boolean;
  consentGivenOn: string | null;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

function isRealCalendarDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
  );
}

export function parsePractitionerSmsConsentInput(
  raw: {
    attest: FormDataEntryValue | null | undefined;
    evidence: FormDataEntryValue | null | undefined;
    dateKnown: FormDataEntryValue | null | undefined;
    givenOn: FormDataEntryValue | null | undefined;
  },
  studioToday: string,
): { ok: true; value: PractitionerSmsConsentInput } | { ok: false; message: string } {
  if (raw.attest !== "yes") {
    return {
      ok: false,
      message: `Confirm the person agreed to ${PRACTITIONER_SMS_CONSENT_SCOPE_TEXT}.`,
    };
  }

  const evidence = typeof raw.evidence === "string" ? raw.evidence.trim() : "";
  if (
    evidence.length < SMS_CONSENT_EVIDENCE_MIN ||
    evidence.length > SMS_CONSENT_EVIDENCE_MAX ||
    CONTROL_CHARACTER.test(evidence)
  ) {
    return {
      ok: false,
      message: `Say where the evidence of their agreement is (${SMS_CONSENT_EVIDENCE_MIN} to ${SMS_CONSENT_EVIDENCE_MAX} characters, one line).`,
    };
  }

  if (raw.dateKnown !== "known" && raw.dateKnown !== "unknown") {
    return { ok: false, message: "Say whether you know the day they agreed." };
  }

  if (raw.dateKnown === "unknown") {
    return {
      ok: true,
      value: {
        scope: PRACTITIONER_SMS_CONSENT_SCOPE,
        evidenceRef: evidence,
        consentDateKnown: false,
        consentGivenOn: null,
      },
    };
  }

  const givenOn = typeof raw.givenOn === "string" ? raw.givenOn.trim() : "";
  if (!isRealCalendarDay(givenOn)) {
    return { ok: false, message: "Enter the day they agreed, or choose that it is not known." };
  }
  if (givenOn < SMS_CONSENT_EARLIEST_DAY) {
    return { ok: false, message: "Enter a real day they agreed, from 2000 onward." };
  }
  if (givenOn > studioToday) {
    return { ok: false, message: "The day they agreed can't be in the future." };
  }

  return {
    ok: true,
    value: {
      scope: PRACTITIONER_SMS_CONSENT_SCOPE,
      evidenceRef: evidence,
      consentDateKnown: true,
      consentGivenOn: givenOn,
    },
  };
}

export const OWNER_ATTESTATION_NEEDS_CLIENT_OPT_IN =
  "Saved on their record, but Hone won't text them from it. Texts now need the person's own opt-in on your waitlist form.";
