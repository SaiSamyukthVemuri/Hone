import type { SmsType } from "@/lib/types/database";
import { normalizePhoneForSms } from "./phone";

// ===========================================================================
// 0409 / 0410: THE SEND-TIME SMS VERDICT (texting self-serve PR1)
// ===========================================================================
//
// DATA SHAPE.
//   Consent ledger (0409 sms_consent_events): (studio_id, phone E.164, purpose) -> wording text, wording version, source, created_at.
//     Current consent for (studio, phone, purpose) = at least one row.
//   Keyword ledger (0410 sms_keyword_events): (sender E.164 | null, phone E.164) -> STOP / START events with their time.
//   Facts (0410 sms_send_permission_facts): for ONE (studio, phone), the consented purposes, whether only an old unworded consent exists
//     (clients.sms_consent_at), and, per sender, the latest STOP and START.
//   Verdict (here, pure): smsSendVerdict(facts, { purpose, sender }) -> { ok: true } | { ok: false, reason }.
//
// SAM'S RULE (4 Dec 2026, D2). STOP immediately blocks. START restores texting only from the same sender number, for the same phone, and
// only for purposes the client already agreed to with the studio: the verdict needs BOTH a consent row for the purpose AND no un-lifted STOP,
// so "restores only previously agreed purposes" is not separate logic. A START never creates consent. There is no elapsed-time reset.
//
// STOP SCOPE (Sam, 7 Dec 2026, replacing the 4 Dec per-sender scope): a STOP to any number blocks every text to that phone from every
// number (queued reminders included). START restores only the number that received it; another number stays blocked until the phone
// sends START to it. A STOP whose sender is unknown (legacy backfill, unusable To) blocks every sender until its scope is resolved: no START
// and no consent row lifts it. When the OUTBOUND sender cannot be named, any standing STOP blocks (fail closed).
//
// OLD CONSENT (Sam, 4 Dec 2026): a consent is sendable only with the phone AND the wording text and version. One recorded only on the
// client row has none of them: `needs_fresh_consent`, distinct from never having agreed, so a later re-consent request can find them.
// ===========================================================================

/** What a client can agree to receive. Mirrors the 0409 enum `sms_consent_purpose`; a closed set. */
export const SMS_CONSENT_PURPOSES = ["appointment_confirmations", "appointment_reminders"] as const;
export type SmsConsentPurpose = (typeof SMS_CONSENT_PURPOSES)[number];

/** The purpose an appointment SMS needs consent for. Exhaustive: a new SmsType fails to compile here. */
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
  /** E.164, or null for a STOP whose sender is unknown. */
  sender: string | null;
  lastStopAt: string | null;
  lastStartAt: string | null;
  /**
   * From SQL (0410 sms_send_permission_facts): the pair's latest STOP has no later START, ordered by SEQUENCE, never by time. Always set
   * on facts read from the database; when absent (a hand-built fixture) the times decide, a tie failing closed.
   */
  stopStands?: boolean;
  /** From SQL: a START on this sender later than the row stamp passed with the read (microseconds; a tie is not later). */
  startAfterRowStamp?: boolean;
};

export type SmsPermissionFacts = {
  /** The normalized number the facts are about; null when the number is not addressable. */
  phone: string | null;
  purposes: ReadonlyArray<SmsConsentPurpose>;
  /** The latest worded consent time per purpose at this studio and phone (absent when the facts carry none). */
  consentAt?: Partial<Record<SmsConsentPurpose, string>>;
  /** The latest worded consent per purpose that carries proof the client controls the phone (phone_verified_at). */
  verifiedConsentAt?: Partial<Record<SmsConsentPurpose, string>>;
  /** From SQL, per purpose: a verified consent later than the latest unknown-sender STOP (microseconds; a tie is not later). */
  verifiedAfterUnknownStop?: Partial<Record<SmsConsentPurpose, boolean>>;
  /** From SQL, per purpose: a verified consent later than the row stamp passed with the read. */
  verifiedAfterRowStamp?: Partial<Record<SmsConsentPurpose, boolean>>;
  /**
   * From SQL (0426), per purpose: the wording version of the LATEST consent row; null when the read did not report one. Absent entirely
   * when the facts carry no consent rows (a fixture without them).
   */
  consentVersion?: Partial<Record<SmsConsentPurpose, string | null>>;
  /** A client of the studio at this number holds a consent only on its row (no phone, wording or version recorded with it). */
  unwordedConsent: boolean;
  /**
   * From SQL (0423), when the facts were read with a row stamp: a ledger STOP for this phone carries exactly that stamp's time
   * (millisecond precision, the route stamps the event's own time). Absent or false = the ledger cannot explain the stamp.
   */
  stampExplained?: boolean;
  /** From SQL: the keyword ledger holds a hash under a key the caller does not have (or no key list was sent). The read is unusable: fail closed. */
  keyringGap?: boolean;
  keywords: ReadonlyArray<SenderKeywordFacts>;
};

export type SmsVerdictReason = "invalid_phone" | "stopped" | "needs_fresh_consent" | "needs_renewed_consent" | "no_consent_for_purpose";

/**
 * HON-93 (OPS decision, 6 Dec 2026): consent wording versions whose texts PAUSE until the client agrees to the current wording themselves.
 * v2 named Hone, not the studio, as the sender. Its rows are never rewritten; the verdict answers `needs_renewed_consent`, the chart offers
 * "Request text consent", and the client's own submit records the current version. Fail safe: listed by default.
 */
export const RENEWAL_REQUIRED_VERSIONS: ReadonlyArray<string> = ["appointment_sms_consent_v2"];
/** `grace: true` marks a send allowed only by the legacy-consent grace (lib/sms/legacy-consent-grace.ts); it is counted and logged. */
export type SmsVerdict = { ok: true; grace?: true } | { ok: false; reason: SmsVerdictReason };

function ms(iso: string | null): number | null {
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** True when this sender's own STOP has not been lifted by a later START to the same sender. */
function senderStopStands(k: SenderKeywordFacts): boolean {
  if (k.stopStands !== undefined) return k.stopStands;
  const stop = ms(k.lastStopAt);
  if (k.lastStopAt !== null && stop === null) return true; // an unreadable time fails closed
  if (stop === null) return false;
  const start = ms(k.lastStartAt);
  return start === null || start <= stop;
}

/** The latest START on `sender` for this phone (ms), null when there is none; NaN when its time is unreadable (fails closed below). */
function startOn(keywords: ReadonlyArray<SenderKeywordFacts>, sender: string): number | null {
  const own = keywords.find((k) => k.sender === sender);
  if (!own || own.lastStartAt === null) return null;
  return ms(own.lastStartAt) ?? Number.NaN;
}

/**
 * Whether a STOP blocks texting this phone from `sender` (E.164, or null when the outbound sender cannot be named). Pure.
 *
 * SAM'S RULES (7 Dec 2026).
 *   - STOP is phone-wide: a STOP sent to ANY number blocks texts from every number.
 *   - START restores ONLY the number that received it. A STOP to X blocks Y until the phone sends START to Y after that STOP (a tie, or an
 *     unreadable time, fails closed). A START to X lifts X's own STOP and nothing else.
 *   - A STOP whose sender is unknown (legacy backfill, unusable To, a shared-number STOP after 0427) stays suppressed until its scope is
 *     resolved: no START lifts it, and neither does a worded consent, because 0409's consent rows name the studio but not the sending
 *     number (written re-consent must name both).
 * With no outbound sender named (one shared number, picked by a Messaging Service), any standing STOP blocks.
 */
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
    // A STOP to ANOTHER number: lifted for `sender` only by a START to `sender` strictly later than it.
    if (k.lastStopAt === null) continue;
    const stop = ms(k.lastStopAt);
    const start = startOn(keywords, sender);
    if (stop === null || start === null || Number.isNaN(start) || start <= stop) return true;
  }
  return false;
}

/**
 * A Twilio STOP stamped on the client row at `rowStopAt` stands unless the ledger holds a START for this phone LATER than the stamp, from
 * the sender being checked (any sender when the outbound sender is unknown). This closes the deploy window: a STOP handled by the
 * pre-0410 route, or one whose From the ledger could not normalize, exists only as a row stamp, and must still block. An unreadable
 * stamp time fails closed. No consent lifts a stamp (Sam, 7 Dec 2026: an unknown-scope STOP stays until its scope is resolved).
 */
export function rowStopStands(
  keywords: ReadonlyArray<SenderKeywordFacts>,
  sender: string | null,
  rowStopAt: string | null,
  stampExplained = false,
): boolean {
  if (rowStopAt === null) return false;
  // HON-93: the STOP route stamps every matching client row phone-wide, whichever studio number the person texted, with the ledger STOP's
  // own time. A stamp the ledger EXPLAINS (SQL found a STOP for this phone at exactly that time) defers to the ledger's decision
  // (stopBlocks: phone-wide STOP, START per number). A stamp the ledger cannot explain (the pre-0410 deploy window, an unusable To, a STOP
  // with no MessageSid stamped at request time) ALWAYS stands, whatever else the ledger holds for other numbers; only a later START to
  // this sender lifts it, as below. No consent does (Sam, 7 Dec 2026).
  if (stampExplained) return false;
  const stamped = ms(rowStopAt);
  return !keywords.some((k) => {
    if (!(sender === null || k.sender === sender)) return false;
    // SQL's answer when the facts were read with this stamp; otherwise (a fixture) the times, a tie failing closed.
    if (k.startAfterRowStamp !== undefined) return k.startAfterRowStamp;
    if (stamped === null) return false;
    const start = ms(k.lastStartAt);
    return start !== null && start > stamped;
  });
}

/** The send-time verdict. Pure. `rowStopAt`: the client row's Twilio-STOP stamp, when it has one. */
export function smsSendVerdict(
  facts: SmsPermissionFacts,
  input: { purpose: SmsConsentPurpose; sender: string | null; rowStopAt?: string | null; legacyGrace?: boolean },
): SmsVerdict {
  if (!facts.phone) return { ok: false, reason: "invalid_phone" };
  if (stopBlocks(facts.keywords, input.sender)) return { ok: false, reason: "stopped" };
  if (rowStopStands(facts.keywords, input.sender, input.rowStopAt ?? null, facts.stampExplained === true)) return { ok: false, reason: "stopped" };
  if (facts.purposes.includes(input.purpose)) {
    // 0426: consent whose latest wording is on the renewal list pauses. A read that reports no version for a consented purpose (an
    // older reader) fails closed the same way. The legacy grace never applies here: it covers only row-only consent.
    if (facts.consentVersion !== undefined) {
      const v = facts.consentVersion[input.purpose] ?? null;
      if (v === null || RENEWAL_REQUIRED_VERSIONS.includes(v)) return { ok: false, reason: "needs_renewed_consent" };
    }
    return { ok: true };
  }
  // No worded consent for this purpose. An old row-only consent means "ask again", not "never agreed".
  // The legacy-consent grace (transition plan Option 1) applies only HERE: after both STOP checks above, only to a legacy row-only
  // consent with no worded consent for any purpose, and only for the appointment purposes this verdict is typed to.
  if (facts.purposes.length === 0 && facts.unwordedConsent) {
    return input.legacyGrace === true ? { ok: true, grace: true } : { ok: false, reason: "needs_fresh_consent" };
  }
  return { ok: false, reason: "no_consent_for_purpose" };
}

/**
 * LEGACY (HON-93): the Hone-wide number from the environment. No send path uses it any more (sendSmsSafely takes the studio's own
 * approved sender, and a studio without one sends nothing). It remains only for a caller that has no studio in hand, where null fails
 * closed: ANY standing STOP on that phone blocks.
 */
export function currentSmsSender(env: Record<string, string | undefined> = process.env): string | null {
  if (env.TWILIO_MESSAGING_SERVICE_SID) return null;
  return normalizePhoneForSms(env.TWILIO_FROM_NUMBER ?? null);
}

/** Parse the 0410 facts payload. Anything malformed is null (the caller fails closed). */
export function parseSmsPermissionFacts(raw: unknown): SmsPermissionFacts | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const phone = r.phone;
  if (phone !== null && typeof phone !== "string") return null;
  if (!Array.isArray(r.purposes) || !Array.isArray(r.keywords) || typeof r.unworded_consent !== "boolean") return null;
  const purposes: SmsConsentPurpose[] = [];
  for (const p of r.purposes) {
    // An unknown purpose (a value added to the enum later) is simply not one of ours.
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

// ---------------------------------------------------------------------------
// Inbound keywords, decided without a clock. The database writer (0410 record_sms_keyword) applies the same rules under a per-pair lock;
// these pure twins are what the STOP/START matrix (tests/lib/sms/stop-start-matrix) drives.
// ---------------------------------------------------------------------------

export type StopDecision = { outcome: "recorded" | "duplicate" | "nothing_to_stop" };
export type StartDecision = { outcome: "restored" | "noop" | "duplicate"; restoredPurposes: SmsConsentPurpose[] };

type KeywordInput = {
  messageSid: string | null;
  /** The client's phone (the inbound From), as received. */
  senderPhone: string;
  /** The number the message arrived on (the inbound To), as received; null when unknown. */
  studioNumber: string | null;
  /** MessageSids already in the keyword ledger. */
  recordedMessageSids: ReadonlySet<string>;
};

/** STOP: one event per MessageSid; an unusable phone stops nothing. An unknown studio number is still recorded (it blocks every sender). */
export function decideStop(input: KeywordInput): StopDecision {
  if (!normalizePhoneForSms(input.senderPhone)) return { outcome: "nothing_to_stop" };
  if (input.messageSid && input.recordedMessageSids.has(input.messageSid)) return { outcome: "duplicate" };
  return { outcome: "recorded" };
}

/**
 * Whether a START to `number` lifts anything for that number: its own STOP still stands, or a STOP to another known number is later than
 * `number`'s latest START (STOP is phone-wide; START restores only the number that received it). An unknown-sender STOP is never lifted
 * by START, so it does not count. The SQL twin is 0410 record_sms_keyword (by sequence there).
 */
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

/**
 * START: lifts the block on the number it arrived on, for this phone, and restores exactly the purposes the client already agreed to with
 * that studio (`agreedPurposes`, from the consent ledger). It never grants a purpose and takes no clock: any elapsed time restores.
 * It restores ONLY that number (Sam, 7 Dec 2026): a STOP to another number still blocks every other number. Nothing is restored (noop)
 * when nothing blocks THAT number (never stopped, already restored) or only an unknown-sender STOP stands.
 */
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

// ---------------------------------------------------------------------------
// What Hone may TELL the person after START or a free-text opt-out (Sam, 4 Dec 2026): never more than is true.
// ---------------------------------------------------------------------------

export type StartReply = "resumed" | "still_blocked" | "none";

/**
 * The reply to START.
 *   resumed        the START lifted the STOP on this number AND, read back afterwards, at least one previously agreed purpose at some
 *                  studio now passes the full send verdict (no unknown-sender STOP, no row-only stamp, no 21610 block left).
 *   still_blocked  the START lifted nothing that lets texts flow, or nothing at all, while a block still stands for this phone (a legacy
 *                  or unknown-sender STOP, a row-only stamp): say texts can't be turned back on and reminders come by email.
 *   none           nothing was stopped (or this is a retry of a START already answered, or the read-back failed): Hone says nothing
 *                  rather than guess. Twilio's own opt-in auto-reply, if the Messaging Service sends one, is the only reply.
 */
export function chooseStartReply(input: {
  outcome: "restored" | "noop" | "duplicate";
  readBack: { resumes: boolean; stillBlocked: boolean } | null;
}): StartReply {
  if (input.outcome === "duplicate" || input.readBack === null) return "none";
  // "resumed" also requires that no block stands anywhere for this phone: once verified re-consent exists, one studio could resume while
  // another studio's legacy STOP or row stamp still stands, and "back on" would over-claim. Under-claiming is the safe direction.
  if (input.outcome === "restored") return input.readBack.resumes && !input.readBack.stillBlocked ? "resumed" : "still_blocked";
  return input.readBack.stillBlocked ? "still_blocked" : "none";
}

/**
 * The reply to a free-text opt-out. It may say "Reply START to resubscribe" ONLY when a START to this same number could actually lift the
 * block: the STOP was recorded on a known sender and no unknown-sender STOP stands for the phone. Otherwise (unknown or unusable sender,
 * no ledger event, a legacy STOP, or the read failed) it says reminders will come by email.
 */
export function chooseFreeTextStopReply(input: { stopOnKnownSender: boolean; unknownSenderStopStands: boolean | null }): "start_can_lift" | "email" {
  return input.stopOnKnownSender && input.unknownSenderStopStands === false ? "start_can_lift" : "email";
}

/** Whether an unknown-sender STOP stands for this phone (no consent considered: it is studio-independent). */
export function unknownSenderStopStands(keywords: ReadonlyArray<SenderKeywordFacts>): boolean {
  return keywords.some((k) => k.sender === null && senderStopStands(k));
}
