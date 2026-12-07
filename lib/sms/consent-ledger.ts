import type { SmsType } from "@/lib/types/database";
import { normalizePhoneForSms } from "./phone";


export const SMS_CONSENT_PURPOSES = ["appointment_confirmations", "appointment_reminders"] as const;
export type SmsConsentPurpose = (typeof SMS_CONSENT_PURPOSES)[number];

export function purposeForSmsType(smsType: SmsType): SmsConsentPurpose {
  switch (smsType) {
    case "confirmation":
      return "appointment_confirmations";
    case "reminder_24h":
    case "reminder_2h":
      return "appointment_reminders";
    default: {
      const unreachable: never = smsType;
      throw new Error(`no SMS consent purpose for ${String(unreachable)}`);
    }
  }
}

export type SenderKeywordFacts = {
  sender: string | null;
  lastStopAt: string | null;
  lastStartAt: string | null;
  stopStands?: boolean;
  startAfterRowStamp?: boolean;
};

export type SmsPermissionFacts = {
  phone: string | null;
  purposes: ReadonlyArray<SmsConsentPurpose>;
  consentAt?: Partial<Record<SmsConsentPurpose, string>>;
  verifiedConsentAt?: Partial<Record<SmsConsentPurpose, string>>;
  verifiedAfterUnknownStop?: Partial<Record<SmsConsentPurpose, boolean>>;
  verifiedAfterRowStamp?: Partial<Record<SmsConsentPurpose, boolean>>;
  consentVersion?: Partial<Record<SmsConsentPurpose, string | null>>;
  unwordedConsent: boolean;
  stampExplained?: boolean;
  keyringGap?: boolean;
  keywords: ReadonlyArray<SenderKeywordFacts>;
};

export type SmsVerdictReason = "invalid_phone" | "stopped" | "needs_fresh_consent" | "needs_renewed_consent" | "no_consent_for_purpose";

export const RENEWAL_REQUIRED_VERSIONS: ReadonlyArray<string> = ["appointment_sms_consent_v2"];
export type SmsVerdict = { ok: true; grace?: true } | { ok: false; reason: SmsVerdictReason };

function ms(iso: string | null): number | null {
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

function senderStopStands(k: SenderKeywordFacts): boolean {
  if (k.stopStands !== undefined) return k.stopStands;
  const stop = ms(k.lastStopAt);
  if (k.lastStopAt !== null && stop === null) return true;
  if (stop === null) return false;
  const start = ms(k.lastStartAt);
  return start === null || start <= stop;
}

function startOn(keywords: ReadonlyArray<SenderKeywordFacts>, sender: string): number | null {
  const own = keywords.find((k) => k.sender === sender);
  if (!own || own.lastStartAt === null) return null;
  return ms(own.lastStartAt) ?? Number.NaN;
}

export function stopBlocks(keywords: ReadonlyArray<SenderKeywordFacts>, sender: string | null): boolean {
  for (const k of keywords) {
    if (k.sender === null) {
      if (senderStopStands(k)) return true;
      continue;
    }
    if (sender === null || k.sender === sender) {
      if (senderStopStands(k)) return true;
      continue;
    }
    if (k.lastStopAt === null) continue;
    const stop = ms(k.lastStopAt);
    const start = startOn(keywords, sender);
    if (stop === null || start === null || Number.isNaN(start) || start <= stop) return true;
  }
  return false;
}

export function rowStopStands(
  keywords: ReadonlyArray<SenderKeywordFacts>,
  sender: string | null,
  rowStopAt: string | null,
  stampExplained = false,
): boolean {
  if (rowStopAt === null) return false;
  if (stampExplained) return false;
  const stamped = ms(rowStopAt);
  return !keywords.some((k) => {
    if (!(sender === null || k.sender === sender)) return false;
    if (k.startAfterRowStamp !== undefined) return k.startAfterRowStamp;
    if (stamped === null) return false;
    const start = ms(k.lastStartAt);
    return start !== null && start > stamped;
  });
}

export function smsSendVerdict(
  facts: SmsPermissionFacts,
  input: { purpose: SmsConsentPurpose; sender: string | null; rowStopAt?: string | null; legacyGrace?: boolean },
): SmsVerdict {
  if (!facts.phone) return { ok: false, reason: "invalid_phone" };
  if (stopBlocks(facts.keywords, input.sender)) return { ok: false, reason: "stopped" };
  if (rowStopStands(facts.keywords, input.sender, input.rowStopAt ?? null, facts.stampExplained === true)) return { ok: false, reason: "stopped" };
  if (facts.purposes.includes(input.purpose)) {
    if (facts.consentVersion !== undefined) {
      const v = facts.consentVersion[input.purpose] ?? null;
      if (v === null || RENEWAL_REQUIRED_VERSIONS.includes(v)) return { ok: false, reason: "needs_renewed_consent" };
    }
    return { ok: true };
  }
  if (facts.purposes.length === 0 && facts.unwordedConsent) {
    return input.legacyGrace === true ? { ok: true, grace: true } : { ok: false, reason: "needs_fresh_consent" };
  }
  return { ok: false, reason: "no_consent_for_purpose" };
}

export function currentSmsSender(env: Record<string, string | undefined> = process.env): string | null {
  if (env.TWILIO_MESSAGING_SERVICE_SID) return null;
  return normalizePhoneForSms(env.TWILIO_FROM_NUMBER ?? null);
}

export function parseSmsPermissionFacts(raw: unknown): SmsPermissionFacts | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const phone = r.phone;
  if (phone !== null && typeof phone !== "string") return null;
  if (!Array.isArray(r.purposes) || !Array.isArray(r.keywords) || typeof r.unworded_consent !== "boolean") return null;
  const purposes: SmsConsentPurpose[] = [];
  for (const p of r.purposes) {
    if ((SMS_CONSENT_PURPOSES as ReadonlyArray<unknown>).includes(p)) purposes.push(p as SmsConsentPurpose);
  }
  const consentAt: Partial<Record<SmsConsentPurpose, string>> = {};
  const verifiedConsentAt: Partial<Record<SmsConsentPurpose, string>> = {};
  let verifiedAfterUnknownStop: Partial<Record<SmsConsentPurpose, boolean>> | undefined;
  let verifiedAfterRowStamp: Partial<Record<SmsConsentPurpose, boolean>> | undefined;
  let consentVersion: Partial<Record<SmsConsentPurpose, string | null>> | undefined;
  if (r.consents !== undefined) {
    if (!Array.isArray(r.consents)) return null;
    for (const c of r.consents) {
      if (!c || typeof c !== "object") return null;
      const e = c as Record<string, unknown>;
      if (typeof e.last_at !== "string") return null;
      if (e.last_verified_at !== undefined && e.last_verified_at !== null && typeof e.last_verified_at !== "string") return null;
      if (e.last_version !== undefined && e.last_version !== null && typeof e.last_version !== "string") return null;
      if ((SMS_CONSENT_PURPOSES as ReadonlyArray<unknown>).includes(e.purpose)) {
        consentAt[e.purpose as SmsConsentPurpose] = e.last_at;
        (consentVersion ??= {})[e.purpose as SmsConsentPurpose] = typeof e.last_version === "string" ? e.last_version : null;
        if (typeof e.last_verified_at === "string") verifiedConsentAt[e.purpose as SmsConsentPurpose] = e.last_verified_at;
        if (typeof e.verified_after_unknown_stop === "boolean") {
          (verifiedAfterUnknownStop ??= {})[e.purpose as SmsConsentPurpose] = e.verified_after_unknown_stop;
        }
        if (typeof e.verified_after_row_stamp === "boolean") {
          (verifiedAfterRowStamp ??= {})[e.purpose as SmsConsentPurpose] = e.verified_after_row_stamp;
        }
      }
    }
  }
  const keywords: SenderKeywordFacts[] = [];
  for (const k of r.keywords) {
    if (!k || typeof k !== "object") return null;
    const e = k as Record<string, unknown>;
    const okStr = (v: unknown) => v === null || typeof v === "string";
    if (!okStr(e.sender) || !okStr(e.last_stop_at) || !okStr(e.last_start_at)) return null;
    if (e.stop_stands !== undefined && typeof e.stop_stands !== "boolean") return null;
    if (e.start_after_row_stamp !== undefined && typeof e.start_after_row_stamp !== "boolean") return null;
    keywords.push({
      sender: e.sender as string | null,
      lastStopAt: e.last_stop_at as string | null,
      lastStartAt: e.last_start_at as string | null,
      ...(typeof e.stop_stands === "boolean" ? { stopStands: e.stop_stands } : {}),
      ...(typeof e.start_after_row_stamp === "boolean" ? { startAfterRowStamp: e.start_after_row_stamp } : {}),
    });
  }
  return {
    phone: phone as string | null,
    purposes,
    consentAt,
    verifiedConsentAt,
    ...(verifiedAfterUnknownStop ? { verifiedAfterUnknownStop } : {}),
    ...(verifiedAfterRowStamp ? { verifiedAfterRowStamp } : {}),
    ...(consentVersion ? { consentVersion } : {}),
    unwordedConsent: r.unworded_consent,
    ...(typeof r.stamp_explained === "boolean" ? { stampExplained: r.stamp_explained } : {}),
    ...(r.keyring_gap === true ? { keyringGap: true } : {}),
    keywords,
  };
}


export type StopDecision = { outcome: "recorded" | "duplicate" | "nothing_to_stop" };
export type StartDecision = { outcome: "restored" | "noop" | "duplicate"; restoredPurposes: SmsConsentPurpose[] };

type KeywordInput = {
  messageSid: string | null;
  senderPhone: string;
  studioNumber: string | null;
  recordedMessageSids: ReadonlySet<string>;
};

export function decideStop(input: KeywordInput): StopDecision {
  if (!normalizePhoneForSms(input.senderPhone)) return { outcome: "nothing_to_stop" };
  if (input.messageSid && input.recordedMessageSids.has(input.messageSid)) return { outcome: "duplicate" };
  return { outcome: "recorded" };
}

function startLifts(keywords: ReadonlyArray<SenderKeywordFacts>, number: string): boolean {
  const own = keywords.find((k) => k.sender === number);
  if (own && senderStopStands(own)) return true;
  const start = startOn(keywords, number);
  return keywords.some((k) => {
    if (k.sender === null || k.sender === number || k.lastStopAt === null) return false;
    const stop = ms(k.lastStopAt);
    return stop === null || start === null || Number.isNaN(start) || start <= stop;
  });
}

export function decideStart(
  input: KeywordInput & { agreedPurposes: ReadonlyArray<SmsConsentPurpose>; keywords: ReadonlyArray<SenderKeywordFacts> },
): StartDecision {
  const phone = normalizePhoneForSms(input.senderPhone);
  const number = normalizePhoneForSms(input.studioNumber);
  if (!phone || !number) return { outcome: "noop", restoredPurposes: [] };
  if (input.messageSid && input.recordedMessageSids.has(input.messageSid)) return { outcome: "duplicate", restoredPurposes: [] };
  if (!startLifts(input.keywords, number)) return { outcome: "noop", restoredPurposes: [] };
  const restored = SMS_CONSENT_PURPOSES.filter((p) => input.agreedPurposes.includes(p));
  return { outcome: "restored", restoredPurposes: restored };
}


export type StartReply = "resumed" | "waitlist" | "both" | "email_only" | "resumed_email_only" | "still_blocked" | "none";

export type WaitlistStartOutcome = { resumed: boolean; emailOnly: boolean };

export function chooseStartReply(input: {
  outcome: "restored" | "noop" | "duplicate";
  readBack: { resumes: boolean; stillBlocked: boolean } | null;
  waitlist: WaitlistStartOutcome | null;
}): StartReply {
  if (input.outcome === "duplicate" || input.readBack === null) return "none";
  if (input.outcome === "noop") return input.readBack.stillBlocked ? "still_blocked" : "none";
  if (input.waitlist === null) return "none";
  const appointment = input.readBack.resumes && !input.readBack.stillBlocked;
  if (appointment && input.waitlist.resumed) return "both";
  if (appointment && input.waitlist.emailOnly) return "resumed_email_only";
  if (appointment) return "resumed";
  if (input.waitlist.resumed) return "waitlist";
  if (input.waitlist.emailOnly) return "email_only";
  return "still_blocked";
}

export function chooseFreeTextStopReply(input: { stopOnKnownSender: boolean; unknownSenderStopStands: boolean | null }): "start_can_lift" | "email" {
  return input.stopOnKnownSender && input.unknownSenderStopStands === false ? "start_can_lift" : "email";
}

export function unknownSenderStopStands(keywords: ReadonlyArray<SenderKeywordFacts>): boolean {
  return keywords.some((k) => k.sender === null && senderStopStands(k));
}
