import { describe, expect, it } from "vitest";
import {
  chooseFreeTextStopReply,
  chooseStartReply,
  currentSmsSender,
  decideStart,
  decideStop,
  parseSmsPermissionFacts,
  purposeForSmsType,
  smsSendVerdict,
  rowStopStands,
  stopBlocks,
  type SenderKeywordFacts,
  type SmsPermissionFacts,
} from "@/lib/sms/consent-ledger";
import { FREE_TEXT_STOP_PHRASES } from "@/lib/sms/keywords";
import { isHelpKeyword, isStartKeyword, isStopKeyword } from "@/lib/sms/twilio";
const A = "+16045550100";
const B = "+16045550200";
const P = "+16475551234";
const T0 = "2026-12-01T10:00:00.000Z";
const T1 = "2026-12-01T10:00:01.000Z";
const T2 = "2026-12-31T10:00:00.000Z";
const BOTH = ["appointment_confirmations", "appointment_reminders"] as const;
const facts = (over: Partial<SmsPermissionFacts> = {}): SmsPermissionFacts => ({
  phone: P,
  purposes: [...BOTH],
  unwordedConsent: false,
  keywords: [],
  ...over,
});
const stop = (sender: string | null, at = T0): SenderKeywordFacts => ({ sender, lastStopAt: at, lastStartAt: null });
describe("purpose mapping", () => {
  it("a confirmation needs appointment_confirmations; both reminders need appointment_reminders", () => {
    expect(purposeForSmsType("confirmation")).toBe("appointment_confirmations");
    expect(purposeForSmsType("reminder_24h")).toBe("appointment_reminders");
    expect(purposeForSmsType("reminder_2h")).toBe("appointment_reminders");
  });
});
describe("smsSendVerdict", () => {
  it("sends with a worded consent for the purpose and no STOP", () => {
    for (const purpose of BOTH) expect(smsSendVerdict(facts(), { purpose, sender: A })).toEqual({ ok: true });
  });
  it("consent is per purpose: confirmations only does not allow reminders", () => {
    const f = facts({ purposes: ["appointment_confirmations"] });
    expect(smsSendVerdict(f, { purpose: "appointment_confirmations", sender: A })).toEqual({ ok: true });
    expect(smsSendVerdict(f, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "no_consent_for_purpose" });
  });
  it("an old row-only consent is not sendable and asks for a fresh opt-in (distinct reason)", () => {
    const f = facts({ purposes: [], unwordedConsent: true });
    expect(smsSendVerdict(f, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "needs_fresh_consent" });
    expect(smsSendVerdict(facts({ purposes: [] }), { purpose: "appointment_reminders", sender: A })).toEqual({
      ok: false,
      reason: "no_consent_for_purpose",
    });
  });
  it("an unaddressable number is refused", () => {
    expect(smsSendVerdict(facts({ phone: null }), { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "invalid_phone" });
  });
  it("STOP to A blocks every purpose from A, even with consent", () => {
    const f = facts({ keywords: [stop(A)] });
    for (const purpose of BOTH) expect(smsSendVerdict(f, { purpose, sender: A })).toEqual({ ok: false, reason: "stopped" });
  });
  it("owner decision, 11 Dec: a STOP to A blocks A only; B's separate number keeps texting (STOP is per number)", () => {
    expect(smsSendVerdict(facts({ keywords: [stop(A)] }), { purpose: "appointment_reminders", sender: B })).toEqual({ ok: true });
    expect(smsSendVerdict(facts({ keywords: [stop(A)] }), { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "stopped" });
    expect(stopBlocks([stop(A)], B)).toBe(false);
    expect(stopBlocks([stop(A)], A)).toBe(true);
  });
  it("owner decision, 11 Dec: a START restores the number that received it, and a START elsewhere lifts nothing", () => {
    const startedA = facts({ keywords: [{ sender: A, lastStopAt: T0, lastStartAt: T1 }] });
    expect(smsSendVerdict(startedA, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: true });
    expect(smsSendVerdict(startedA, { purpose: "appointment_reminders", sender: B })).toEqual({ ok: true });
    const startedB = facts({ keywords: [stop(A), { sender: B, lastStopAt: null, lastStartAt: T1 }] });
    expect(smsSendVerdict(startedB, { purpose: "appointment_reminders", sender: B })).toEqual({ ok: true });
    expect(smsSendVerdict(startedB, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "stopped" });
    expect(stopBlocks([stop(A), { sender: B, lastStopAt: null, lastStartAt: "garbage" }], A)).toBe(true);
    expect(stopBlocks([{ sender: A, lastStopAt: "garbage", lastStartAt: null }], A)).toBe(true);
    expect(stopBlocks([stop(A)], null)).toBe(true);
  });
  it("START to A after STOP to A restores A, for the agreed purposes only, and never one not agreed", () => {
    const f = facts({ purposes: ["appointment_confirmations"], keywords: [{ sender: A, lastStopAt: T0, lastStartAt: T1 }] });
    expect(smsSendVerdict(f, { purpose: "appointment_confirmations", sender: A })).toEqual({ ok: true });
    expect(smsSendVerdict(f, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "no_consent_for_purpose" });
  });
  it("START to B does not lift A's STOP", () => {
    const f = facts({ keywords: [stop(A), { sender: B, lastStopAt: null, lastStartAt: T1 }] });
    expect(smsSendVerdict(f, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "stopped" });
  });
  it("a STOP after the START blocks again (latest event wins); equal times fail closed", () => {
    expect(stopBlocks([{ sender: A, lastStopAt: T2, lastStartAt: T1 }], A)).toBe(true);
    expect(stopBlocks([{ sender: A, lastStopAt: T1, lastStartAt: T1 }], A)).toBe(true);
  });
  it("no elapsed time lifts a STOP: only a START does", () => {
    expect(stopBlocks([stop(A, "2025-01-01T00:00:00Z")], A)).toBe(true);
  });
  it("owner decision, 7 Dec: an unknown-sender STOP stays suppressed until its scope is resolved: no consent and no START lifts it", () => {
    const legacy = { sender: null, lastStopAt: T0, lastStartAt: null };
    expect(
      smsSendVerdict(facts({ consentAt: { appointment_reminders: T2 }, keywords: [legacy] }), { purpose: "appointment_reminders", sender: A }),
    ).toEqual({ ok: false, reason: "stopped" });
    expect(
      smsSendVerdict(facts({ verifiedConsentAt: { appointment_reminders: T2 }, keywords: [legacy] }), { purpose: "appointment_reminders", sender: A }),
    ).toEqual({ ok: false, reason: "stopped" });
    expect(
      smsSendVerdict(facts({ verifiedAfterUnknownStop: { appointment_reminders: true }, keywords: [legacy] }), { purpose: "appointment_reminders", sender: A }),
    ).toEqual({ ok: false, reason: "stopped" });
    expect(decideStart({ messageSid: "SM5", senderPhone: P, studioNumber: A, recordedMessageSids: new Set(), agreedPurposes: [...BOTH], keywords: [legacy] }))
      .toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(stopBlocks([legacy, { sender: A, lastStopAt: null, lastStartAt: T2 }], A)).toBe(true);
  });
  it("fresh consent does NOT lift a STOP on a known sender: only a START to that sender does", () => {
    expect(smsSendVerdict(facts({ verifiedConsentAt: { appointment_reminders: T2 }, keywords: [stop(A)] }), { purpose: "appointment_reminders", sender: A })).toEqual({
      ok: false,
      reason: "stopped",
    });
  });
  it("a STOP whose sender is unknown blocks every sender; an unknown outbound sender is blocked by any STOP", () => {
    expect(stopBlocks([stop(null)], A)).toBe(true);
    expect(stopBlocks([stop(null)], B)).toBe(true);
    expect(stopBlocks([stop(A)], null)).toBe(true);
    expect(stopBlocks([], null)).toBe(false);
  });
  it("an unreadable STOP time fails closed", () => {
    expect(stopBlocks([{ sender: A, lastStopAt: "not a time", lastStartAt: T2 }], A)).toBe(true);
  });
});
describe("a Twilio-STOP row stamp stands until a later START from the sender checked (the deploy-window hole)", () => {
  const STAMP = "2026-12-05T10:00:00.000Z";
  const v = (keywords: SenderKeywordFacts[], sender: string | null = A) =>
    smsSendVerdict(facts({ keywords }), { purpose: "appointment_reminders", sender, rowStopAt: STAMP });
  it("a stamp with NO ledger event blocks (a STOP the old route handled, or a From the ledger could not normalize)", () => {
    expect(v([])).toEqual({ ok: false, reason: "stopped" });
  });
  it("a stamp written by the NEW route beside a ledger STOP is lifted by a later START to the same sender", () => {
    expect(v([{ sender: A, lastStopAt: STAMP, lastStartAt: "2026-12-05T10:00:01.000Z", stopWroteRowStamp: true }])).toEqual({ ok: true });
  });
  it("a stamp whose ledger STOP was lost (a shared-number STOP) stands: a later STOP and START to a studio's own number never lift it", () => {
    const later = { sender: B, lastStopAt: "2026-12-05T11:00:00.000Z", lastStartAt: "2026-12-05T11:00:01.000Z", stopWroteRowStamp: false };
    expect(v([later], B)).toEqual({ ok: false, reason: "stopped" });
    expect(v([{ ...later, startAfterRowStamp: true }], B)).toEqual({ ok: false, reason: "stopped" });
    expect(v([{ ...later, stopWroteRowStamp: true }], B)).toEqual({ ok: true });
  });
  it("a stamp no ledger STOP on a known sender wrote stands, even when SQL leaves the field out", () => {
    expect(v([{ sender: A, lastStopAt: STAMP, lastStartAt: "2026-12-05T10:00:01.000Z" }])).toEqual({ ok: false, reason: "stopped" });
    expect(v([{ sender: null, lastStopAt: STAMP, lastStartAt: null, stopWroteRowStamp: true }, { sender: A, lastStopAt: null, lastStartAt: "2026-12-05T10:00:01.000Z" }])).toEqual({
      ok: false,
      reason: "stopped",
    });
  });
  it("a ROW-ONLY stamp (old route, deploy window) is a legacy shared-number STOP: START is a no-op on it and no consent lifts it", () => {
    expect(decideStart({ messageSid: "SM8", senderPhone: P, studioNumber: A, recordedMessageSids: new Set(), agreedPurposes: [...BOTH], keywords: [] }))
      .toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(v([])).toEqual({ ok: false, reason: "stopped" });
    for (const over of [
      { consentAt: { appointment_reminders: "2026-12-05T10:00:01.000Z" } },
      { verifiedConsentAt: { appointment_reminders: "2026-12-05T10:00:01.000Z" } },
      { verifiedAfterRowStamp: { appointment_reminders: true } },
    ]) {
      expect(smsSendVerdict(facts(over), { purpose: "appointment_reminders", sender: A, rowStopAt: STAMP })).toEqual({ ok: false, reason: "stopped" });
    }
  });
  it("a START before the stamp or at the same instant does not lift it; a stamp another number's STOP wrote does not block this number (owner decision, 11 Dec)", () => {
    expect(v([{ sender: A, lastStopAt: STAMP, lastStartAt: "2026-12-05T09:59:59.000Z", stopWroteRowStamp: true }])).toEqual({ ok: false, reason: "stopped" });
    expect(v([{ sender: A, lastStopAt: STAMP, lastStartAt: STAMP, stopWroteRowStamp: true }])).toEqual({ ok: false, reason: "stopped" });
    expect(v([{ sender: B, lastStopAt: STAMP, lastStartAt: null, stopWroteRowStamp: true }])).toEqual({ ok: true });
    expect(v([{ sender: B, lastStopAt: STAMP, lastStartAt: null, stopWroteRowStamp: true }], B)).toEqual({ ok: false, reason: "stopped" });
  });
  it("with an unknown outbound sender, any later START lifts the stamp (a standing ledger STOP still blocks)", () => {
    expect(v([{ sender: B, lastStopAt: STAMP, lastStartAt: "2026-12-05T11:00:00.000Z", stopWroteRowStamp: true }], null)).toEqual({ ok: true });
    expect(v([{ sender: B, lastStopAt: "2026-12-05T12:00:00.000Z", lastStartAt: "2026-12-05T11:00:00.000Z", stopWroteRowStamp: true }], null)).toEqual({
      ok: false,
      reason: "stopped",
    });
  });
  it("an unreadable stamp fails closed; no stamp changes nothing", () => {
    expect(smsSendVerdict(facts(), { purpose: "appointment_reminders", sender: A, rowStopAt: "garbage" })).toEqual({ ok: false, reason: "stopped" });
    expect(smsSendVerdict(facts(), { purpose: "appointment_reminders", sender: A, rowStopAt: null })).toEqual({ ok: true });
  });
});
describe("decideStop / decideStart (no clock)", () => {
  const none = new Set<string>();
  it("STOP is recorded once per MessageSid; an unusable phone stops nothing; an unknown number is still recorded", () => {
    expect(decideStop({ messageSid: "SM1", senderPhone: P, studioNumber: A, recordedMessageSids: none })).toEqual({ outcome: "recorded" });
    expect(decideStop({ messageSid: "SM1", senderPhone: P, studioNumber: A, recordedMessageSids: new Set(["SM1"]) })).toEqual({
      outcome: "duplicate",
    });
    expect(decideStop({ messageSid: "SM2", senderPhone: "abc", studioNumber: A, recordedMessageSids: none })).toEqual({
      outcome: "nothing_to_stop",
    });
    expect(decideStop({ messageSid: "SM3", senderPhone: P, studioNumber: null, recordedMessageSids: none })).toEqual({ outcome: "recorded" });
  });
  const start = (over: Partial<Parameters<typeof decideStart>[0]> = {}) =>
    decideStart({
      messageSid: "SM9",
      senderPhone: P,
      studioNumber: A,
      recordedMessageSids: none,
      agreedPurposes: [...BOTH],
      keywords: [stop(A)],
      ...over,
    });
  it("START to the stopped number restores exactly the agreed purposes", () => {
    expect(start()).toEqual({ outcome: "restored", restoredPurposes: [...BOTH] });
    expect(start({ agreedPurposes: ["appointment_confirmations"] })).toEqual({
      outcome: "restored",
      restoredPurposes: ["appointment_confirmations"],
    });
  });
  it("START with nothing to restore is a no-op: never stopped, already restored, or only an unknown-sender STOP", () => {
    expect(start({ keywords: [] })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ keywords: [{ sender: A, lastStopAt: T0, lastStartAt: T1 }] })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ keywords: [stop(null)] })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ studioNumber: B, keywords: [stop(A), { sender: B, lastStopAt: null, lastStartAt: T1 }] })).toEqual({ outcome: "noop", restoredPurposes: [] });
  });
  it("owner decision, 11 Dec: a START to B after a STOP to A lifts nothing (B was never stopped); a START to A lifts A", () => {
    expect(start({ studioNumber: B })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ studioNumber: B, keywords: [stop(A, T2), { sender: B, lastStopAt: null, lastStartAt: T1 }] })).toEqual({
      outcome: "noop",
      restoredPurposes: [],
    });
    expect(start({ studioNumber: A })).toEqual({ outcome: "restored", restoredPurposes: [...BOTH] });
    expect(start({ studioNumber: B, keywords: [stop(A), stop(B)] })).toEqual({ outcome: "restored", restoredPurposes: [...BOTH] });
  });
  it("START from an unusable phone or to an unknown number restores nothing; a repeated MessageSid is a duplicate", () => {
    expect(start({ senderPhone: "" })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ studioNumber: null })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ recordedMessageSids: new Set(["SM9"]) })).toEqual({ outcome: "duplicate", restoredPurposes: [] });
  });
  it("START never grants a purpose: with no agreement it restores nothing (empty list)", () => {
    expect(start({ agreedPurposes: [] })).toEqual({ outcome: "restored", restoredPurposes: [] });
  });
});
describe("inbound keyword parsing", () => {
  it("opt-out: STOP STOPALL UNSUBSCRIBE CANCEL END QUIT OPTOUT REVOKE, any case, whitespace, trailing punctuation", () => {
    for (const w of ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "REVOKE"]) {
      for (const body of [w, w.toLowerCase(), `  ${w}\n`, `${w}.`, `${w}!`, `${w}!!`]) expect(isStopKeyword(body), body).toBe(true);
    }
    for (const body of ["STOPP", "S T O P", "", null, undefined]) {
      expect(isStopKeyword(body as string), String(body)).toBe(false);
    }
    for (const body of ["stop everything", ".STOP"]) expect(isStopKeyword(body), body).toBe(true);
  });
  it("free-text opt-outs (owner decision, 4 Dec 2026): the thirteen phrases, whole message or first clause, any case, punctuation, apostrophes", () => {
    const positives = [
      "stop texting me",
      "Please stop",
      "STOP PLEASE",
      "Unsubscribe me.",
      "remove me!",
      "Opt me out",
      "opt out",
      "Don't text me",
      "Don\u2019t text me. Thanks",
      "do not text me",
      "No more texts!!",
      "Please stop, thank you",
      "  stop texting me  ",
      "Stop texting",
      "Do not text me again.",
      "No more texts please",
    ];
    for (const body of positives) expect(isStopKeyword(body), body).toBe(true);
    expect(FREE_TEXT_STOP_PHRASES).toHaveLength(13);
  });
  it("free text that is not a clear opt-out does NOT stop", () => {
    const negatives = [
      "stop by the front desk",
      "can you stop the 2pm appointment",
      "don't stop texting me",
      "I will stop in at 3",
      "text me later",
      "please stop by at 3",
      "remove me from the 2pm slot",
      "is it ok to stop the cream before?",
      "no more texts about parking, but reminders are fine",
    ];
    for (const body of negatives) expect(isStopKeyword(body), body).toBe(false);
  });
  it("opt-in: START and UNSTOP only; YES restores nothing (owner: not part of Hone's reactivation)", () => {
    for (const body of ["START", "start", " Unstop ", "START."]) expect(isStartKeyword(body), body).toBe(true);
    for (const body of ["YES", "yes", "START NOW", "restart", "STARTED", ""]) expect(isStartKeyword(body), body).toBe(false);
  });
  it("HELP and INFO keep working and are never STOP or START", () => {
    for (const body of ["HELP", "info", "Help?"]) {
      expect(isHelpKeyword(body), body).toBe(true);
      expect(isStopKeyword(body)).toBe(false);
      expect(isStartKeyword(body)).toBe(false);
    }
  });
});
describe("parse and sender", () => {
  it("parses the 0410 payload and refuses a malformed one", () => {
    expect(
      parseSmsPermissionFacts({
        phone: P,
        purposes: ["appointment_reminders", "studio_waitlist"],
        unworded_consent: false,
        keywords: [{ sender: A, last_stop_at: T0, last_start_at: null }],
      }),
    ).toEqual({ phone: P, purposes: ["appointment_reminders"], consentAt: {}, verifiedConsentAt: {}, unwordedConsent: false, keywords: [stop(A)] });
    expect(
      parseSmsPermissionFacts({
        phone: P,
        purposes: ["appointment_reminders"],
        consents: [
          { purpose: "appointment_reminders", last_at: T1, last_verified_at: T0 },
          { purpose: "appointment_confirmations", last_at: T1, last_verified_at: null },
          { purpose: "studio_waitlist", last_at: T1 },
        ],
        unworded_consent: false,
        keywords: [],
      }),
    ).toMatchObject({
      consentAt: { appointment_reminders: T1, appointment_confirmations: T1 },
      verifiedConsentAt: { appointment_reminders: T0 },
    });
    expect(parseSmsPermissionFacts(null)).toBeNull();
    expect(parseSmsPermissionFacts({ phone: P, purposes: [], keywords: [] })).toBeNull();
    expect(parseSmsPermissionFacts({ phone: P, purposes: [], unworded_consent: false, keywords: [{ sender: 5 }] })).toBeNull();
  });
  it("the outbound sender is TWILIO_FROM_NUMBER, normalized; a Messaging Service alone cannot name it (null)", () => {
    expect(currentSmsSender({ TWILIO_FROM_NUMBER: "(604) 555-0100" })).toBe(A);
    expect(currentSmsSender({ TWILIO_MESSAGING_SERVICE_SID: "MG123" })).toBeNull();
    expect(currentSmsSender({ TWILIO_MESSAGING_SERVICE_SID: "MG123", TWILIO_FROM_NUMBER: "+16045550100" })).toBe(A);
  });
});
describe("what Hone may say (owner decision, 4 Dec 2026): never more than is true", () => {
  it("START: 'resumed' only when restored AND the read-back verdict is ok", () => {
    const none = { resumed: false, emailOnly: false };
    expect(chooseStartReply({ outcome: "restored", readBack: { resumes: true, stillBlocked: false }, waitlist: none })).toBe("resumed");
    expect(chooseStartReply({ outcome: "restored", readBack: { resumes: false, stillBlocked: true }, waitlist: none })).toBe("still_blocked");
    expect(chooseStartReply({ outcome: "restored", readBack: { resumes: false, stillBlocked: false }, waitlist: none })).toBe("still_blocked");
    expect(chooseStartReply({ outcome: "restored", readBack: { resumes: true, stillBlocked: true }, waitlist: none })).toBe("still_blocked");
    expect(chooseStartReply({ outcome: "noop", readBack: { resumes: false, stillBlocked: true }, waitlist: null })).toBe("still_blocked");
    expect(chooseStartReply({ outcome: "noop", readBack: { resumes: true, stillBlocked: false }, waitlist: null })).toBe("none");
    expect(chooseStartReply({ outcome: "duplicate", readBack: { resumes: true, stillBlocked: false }, waitlist: none })).toBe("none");
    expect(chooseStartReply({ outcome: "restored", readBack: null, waitlist: none })).toBe("none");
  });
  it("START (owner decision, 7 Dec 2026): the reply says what the START did to appointment AND waitlist texts", () => {
    const appt = { resumes: true, stillBlocked: false };
    const noAppt = { resumes: false, stillBlocked: false };
    const wl = { resumed: true, emailOnly: false };
    const emailOnly = { resumed: false, emailOnly: true };
    const nothing = { resumed: false, emailOnly: false };
    expect(chooseStartReply({ outcome: "restored", readBack: noAppt, waitlist: wl })).toBe("waitlist");
    expect(chooseStartReply({ outcome: "restored", readBack: appt, waitlist: nothing })).toBe("resumed");
    expect(chooseStartReply({ outcome: "restored", readBack: appt, waitlist: wl })).toBe("both");
    expect(chooseStartReply({ outcome: "restored", readBack: noAppt, waitlist: nothing })).toBe("still_blocked");
    expect(chooseStartReply({ outcome: "restored", readBack: noAppt, waitlist: emailOnly })).toBe("email_only");
    expect(chooseStartReply({ outcome: "restored", readBack: appt, waitlist: emailOnly })).toBe("resumed_email_only");
    expect(chooseStartReply({ outcome: "restored", readBack: { resumes: true, stillBlocked: true }, waitlist: wl })).toBe("waitlist");
    expect(chooseStartReply({ outcome: "restored", readBack: appt, waitlist: null })).toBe("none");
  });
  it("free-text STOP: 'Reply START' only when a START to this number could lift it", () => {
    expect(chooseFreeTextStopReply({ stopOnKnownSender: true, unknownSenderStopStands: false })).toBe("start_can_lift");
    expect(chooseFreeTextStopReply({ stopOnKnownSender: true, unknownSenderStopStands: true })).toBe("email");
    expect(chooseFreeTextStopReply({ stopOnKnownSender: false, unknownSenderStopStands: false })).toBe("email");
    expect(chooseFreeTextStopReply({ stopOnKnownSender: true, unknownSenderStopStands: null })).toBe("email");
  });
});
describe("ordering comes from SQL, never from JavaScript milliseconds (CI flake on #1941)", () => {
  const SAME = "2026-12-05T10:00:00.123456+00:00";
  it("keeps the first number stopped when another number receives START in the same millisecond", () => {
    const verdict = (after: boolean) => {
      const parsed = parseSmsPermissionFacts({
        phone: P, purposes: ["appointment_reminders"], unworded_consent: false,
        keywords: [
          { sender: A, last_stop_at: "2026-12-01T10:00:00.123100Z", last_start_at: null, stop_stands: true, stop_wrote_row_stamp: true },
          { sender: B, last_stop_at: null, last_start_at: "2026-12-01T10:00:00.123900Z", start_after_known_stops: after, start_after_row_stamp: true },
        ],
      })!;
      expect(stopBlocks(parsed.keywords, A)).toBe(true);
      return smsSendVerdict(parsed, { purpose: "appointment_reminders", sender: B, rowStopAt: "2026-12-01T10:00:00.123Z" });
    };
    expect(verdict(true)).toEqual({ ok: true });
    expect(verdict(false)).toEqual({ ok: true });
  });

  it("the parser carries SQL's stop_stands / start_after_row_stamp / verified_after_* and they decide, not the times", () => {
    const parsed = parseSmsPermissionFacts({
      phone: P,
      purposes: ["appointment_reminders"],
      consents: [
        { purpose: "appointment_reminders", last_at: SAME, last_verified_at: SAME, verified_after_unknown_stop: true, verified_after_row_stamp: true, last_version: "appointment_sms_consent_v3" },
      ],
      unworded_consent: false,
      keywords: [{ sender: A, last_stop_at: SAME, last_start_at: SAME, stop_stands: false, start_after_row_stamp: true, stop_wrote_row_stamp: true }],
    })!;
    expect(parsed.keywords[0]).toMatchObject({ stopStands: false, startAfterRowStamp: true, stopWroteRowStamp: true });
    expect(parsed.verifiedAfterUnknownStop).toEqual({ appointment_reminders: true });
    expect(smsSendVerdict(parsed, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: true });
    expect(smsSendVerdict(parsed, { purpose: "appointment_reminders", sender: A, rowStopAt: SAME })).toEqual({ ok: true });
    const legacy = parseSmsPermissionFacts({
      phone: P,
      purposes: ["appointment_reminders"],
      consents: [{ purpose: "appointment_reminders", last_at: SAME, last_verified_at: SAME, verified_after_unknown_stop: true, verified_after_row_stamp: false, last_version: "appointment_sms_consent_v3" }],
      unworded_consent: false,
      keywords: [{ sender: null, last_stop_at: SAME, last_start_at: null, stop_stands: true, start_after_row_stamp: false }],
    })!;
    expect(smsSendVerdict(legacy, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "stopped" });
  });
  it("SQL saying the STOP stands wins over times that would suggest a later START", () => {
    const parsed = parseSmsPermissionFacts({
      phone: P,
      purposes: ["appointment_reminders"],
      unworded_consent: false,
      keywords: [{ sender: A, last_stop_at: T0, last_start_at: T2, stop_stands: true, start_after_row_stamp: false }],
    })!;
    expect(smsSendVerdict(parsed, { purpose: "appointment_reminders", sender: A })).toEqual({ ok: false, reason: "stopped" });
  });
});
describe("two studio numbers: a STOP is scoped to the number texted (HON-93)", () => {
  const STAMP = "2026-12-05T10:00:02.000Z";
  const sendVerdict = (kw: SenderKeywordFacts[], sender: string | null, rowStopAt: string | null, stampExplained?: boolean) =>
    smsSendVerdict(facts({ keywords: kw, ...(stampExplained === undefined ? {} : { stampExplained }) }), {
      purpose: "appointment_reminders",
      sender,
      rowStopAt,
    });
  it("owner decision, 11 Dec: a STOP on A (its row stamp on every studio's rows explained by that event) blocks A only, not B", () => {
    expect(sendVerdict([stop(A)], B, STAMP, true)).toEqual({ ok: true });
    expect(rowStopStands([stop(A)], B, STAMP, true)).toBe(false);
    expect(sendVerdict([stop(A)], A, STAMP, true)).toEqual({ ok: false, reason: "stopped" });
    expect(sendVerdict([stop(A)], B, STAMP, false)).toEqual({ ok: false, reason: "stopped" });
  });
  it("an explained stamp defers to the ledger even for the sender's own STOP: a START on A lifts it", () => {
    const kw: SenderKeywordFacts[] = [{ sender: A, lastStopAt: T0, lastStartAt: T1 }];
    expect(sendVerdict(kw, A, STAMP, true)).toEqual({ ok: true });
  });
  it("a START on A lifts only A: a STOP on B still blocks B", () => {
    const kw: SenderKeywordFacts[] = [{ sender: A, lastStopAt: T0, lastStartAt: T1 }, stop(B)];
    expect(sendVerdict(kw, A, T0, true)).toEqual({ ok: true });
    expect(sendVerdict(kw, B, T0, true)).toEqual({ ok: false, reason: "stopped" });
  });
  it("an unknown-sender STOP still blocks every number, stamp or not", () => {
    expect(sendVerdict([stop(null)], A, null)).toEqual({ ok: false, reason: "stopped" });
    expect(sendVerdict([stop(null)], B, STAMP, true)).toEqual({ ok: false, reason: "stopped" });
    expect(sendVerdict([stop(A), stop(null)], B, STAMP, true)).toEqual({ ok: false, reason: "stopped" });
  });
  it("DEPLOY WINDOW: a stamp with no matching ledger event stands, even beside an unrelated STOP on another number", () => {
    expect(sendVerdict([], B, STAMP, false)).toEqual({ ok: false, reason: "stopped" });
    expect(sendVerdict([stop(B)], A, STAMP, false)).toEqual({ ok: false, reason: "stopped" });
    expect(rowStopStands([stop(B)], A, STAMP, false)).toBe(true);
  });
  it("a facts payload that does not say (a fixture, an older read) is unexplained: the stamp stands", () => {
    expect(sendVerdict([stop(B)], A, STAMP)).toEqual({ ok: false, reason: "stopped" });
  });
  it("a STOP on B that a START already lifted does not explain A's stamp", () => {
    const lifted: SenderKeywordFacts[] = [{ sender: B, lastStopAt: T0, lastStartAt: T1 }];
    expect(sendVerdict(lifted, A, STAMP, false)).toEqual({ ok: false, reason: "stopped" });
  });
  it("an unexplained stamp (a STOP whose ledger write was lost, say to the shared number) stands: a later STOP and START to a studio's own number never lift it", () => {
    const kw: SenderKeywordFacts[] = [{ sender: A, lastStopAt: "2026-12-05T10:30:00.000Z", lastStartAt: "2026-12-05T11:00:00.000Z" }];
    expect(sendVerdict(kw, A, STAMP, false)).toEqual({ ok: false, reason: "stopped" });
    expect(sendVerdict([{ ...kw[0]!, startAfterRowStamp: true }], A, STAMP, false)).toEqual({ ok: false, reason: "stopped" });
    expect(sendVerdict(kw, A, STAMP, true)).toEqual({ ok: true });
  });
  it("an unnameable outbound sender is never 'a different sender': it still blocks", () => {
    expect(sendVerdict([stop(A)], null, STAMP, true)).toEqual({ ok: false, reason: "stopped" });
  });
});
describe("the facts payload carries whether SQL matched the row stamp to a ledger STOP", () => {
  const payload = (extra: Record<string, unknown>) => ({ phone: P, purposes: [], unworded_consent: false, keywords: [], ...extra });
  it("reads stamp_explained true and false", () => {
    expect(parseSmsPermissionFacts(payload({ stamp_explained: true }))?.stampExplained).toBe(true);
    expect(parseSmsPermissionFacts(payload({ stamp_explained: false }))?.stampExplained).toBe(false);
  });
  it("anything else (absent, not a boolean) reads as unexplained, so the stamp stands", () => {
    for (const v of [undefined, null, "true", 1]) {
      expect(parseSmsPermissionFacts(payload({ stamp_explained: v }))?.stampExplained ?? false).toBe(false);
    }
  });
});
