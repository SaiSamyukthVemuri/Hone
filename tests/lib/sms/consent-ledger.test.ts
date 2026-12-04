import { describe, expect, it } from "vitest";
import {
  currentSmsSender,
  decideStart,
  decideStop,
  parseSmsPermissionFacts,
  purposeForSmsType,
  smsSendVerdict,
  stopBlocks,
  type SenderKeywordFacts,
  type SmsPermissionFacts,
} from "@/lib/sms/consent-ledger";
import { isHelpKeyword, isStartKeyword, isStopKeyword } from "@/lib/sms/twilio";

// 0409 / 0410: the pure send-time verdict and the inbound keyword decisions (Sam, 4 Dec 2026). The database twins are pinned against a
// migrated database in tests/db/sms-consent-stop-start-ledger.db.test.ts.

const A = "+16045550100"; // studio A's sender
const B = "+16045550200"; // studio B's sender
const P = "+16475551234"; // the client's phone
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

  it("STOP to A has no effect on B's separate number", () => {
    expect(smsSendVerdict(facts({ keywords: [stop(A)] }), { purpose: "appointment_reminders", sender: B })).toEqual({ ok: true });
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
    // No clock is an input; a STOP from a month ago still blocks.
    expect(stopBlocks([stop(A, "2025-01-01T00:00:00Z")], A)).toBe(true);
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

  it("START with nothing to restore is a no-op: never stopped, already restored, or stopped only on another number", () => {
    expect(start({ keywords: [] })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ keywords: [{ sender: A, lastStopAt: T0, lastStartAt: T1 }] })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ studioNumber: B })).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(start({ keywords: [stop(null)] })).toEqual({ outcome: "noop", restoredPurposes: [] });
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
    for (const body of ["STOP PLEASE", "please stop", "stop texting me", "STOPP", "S T O P", "", null, undefined, ".STOP"]) {
      expect(isStopKeyword(body as string), String(body)).toBe(false);
    }
  });

  it("opt-in: START and UNSTOP; YES is not honoured yet (open ruling)", () => {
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
    ).toEqual({ phone: P, purposes: ["appointment_reminders"], unwordedConsent: false, keywords: [stop(A)] });
    expect(parseSmsPermissionFacts(null)).toBeNull();
    expect(parseSmsPermissionFacts({ phone: P, purposes: [], keywords: [] })).toBeNull();
    expect(parseSmsPermissionFacts({ phone: P, purposes: [], unworded_consent: false, keywords: [{ sender: 5 }] })).toBeNull();
  });

  it("the outbound sender is TWILIO_FROM_NUMBER, normalized; a Messaging Service alone cannot name it (null)", () => {
    expect(currentSmsSender({ TWILIO_FROM_NUMBER: "(604) 555-0100" })).toBe(A);
    expect(currentSmsSender({ TWILIO_MESSAGING_SERVICE_SID: "MG123" })).toBeNull();
    // Both set: sendSmsSafely uses the Messaging Service, whose number is not known here, so the sender is unknown (fail closed).
    expect(currentSmsSender({ TWILIO_MESSAGING_SERVICE_SID: "MG123", TWILIO_FROM_NUMBER: "+16045550100" })).toBeNull();
  });
});
