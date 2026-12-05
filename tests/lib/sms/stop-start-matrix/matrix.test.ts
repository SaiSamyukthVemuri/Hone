import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import {
  currentSmsSender,
  decideStart,
  decideStop,
  rowStopStands,
  smsSendVerdict,
  stopBlocks,
  type SenderKeywordFacts,
  type SmsConsentPurpose,
  type SmsPermissionFacts,
} from "@/lib/sms/consent-ledger";
import { isPhoneSuppressedPhoneWide, selectHoneSuppressionTargets, type SuppressionCandidate } from "@/lib/sms/suppression";
import { noteProviderOptOut } from "@/lib/sms/consent-ledger-store";
import { FREE_TEXT_STOP_PHRASES, isFreeTextOptOut, isHelpKeyword, isStartKeyword, isStopKeyword } from "@/lib/sms/twilio";
import type { SmsType } from "@/lib/types/database";
import { MATRIX, PR5_SEAMS, type MatrixRow } from "./matrix";

// Executes the rows of ./matrix.ts against the PR1 seams (lib/sms/consent-ledger.ts, lib/sms/twilio.ts, lib/sms/phone-suppression-lookup.ts),
// and turns every waiting row into an `it.todo` naming what it waits on. Pure: no database, no provider, synthetic numbers only. The integrity
// block at the bottom keeps the table and this file from drifting.

vi.mock("@/lib/sms/suppression-candidates", () => ({
  readClientSuppressionCandidates: async () => ({ ok: true, candidates: [] }),
  readProspectSuppressionCandidates: async () => ({ ok: true, candidates: [] }),
}));
const { lookupPhoneWideSuppression } = await import("@/lib/sms/phone-suppression-lookup");

const executed = new Set<string>();
/** Registers a case under a matrix row id so the integrity check can see it. */
function row(id: string, title: string, fn: () => void | Promise<void>) {
  executed.add(id);
  it(`${id} ${title}`, fn);
}

// Synthetic numbers. A and B are two studios' own sender numbers; P is the client's phone, P2 another phone.
const A = "+16045550100";
const B = "+16045550200";
const P = "+16475550101";
const P2 = "+16475550202";
const T0 = "2026-12-01T10:00:00.000Z";
const BOTH: readonly SmsConsentPurpose[] = ["appointment_confirmations", "appointment_reminders"];
const APPOINTMENT_TEXTS: SmsType[] = ["confirmation", "reminder_24h", "reminder_2h"];
const ALL_ON = { id: "studio", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };

const at = (offsetMs: number) => new Date(Date.parse(T0) + offsetMs).toISOString();
const facts = (over: Partial<SmsPermissionFacts> = {}): SmsPermissionFacts => ({ phone: P, purposes: [...BOTH], unwordedConsent: false, keywords: [], ...over });
const stoppedAt = (sender: string | null, stopAt = T0, startAt: string | null = null): SenderKeywordFacts => ({ sender, lastStopAt: stopAt, lastStartAt: startAt });
const verdict = (f: SmsPermissionFacts, purpose: SmsConsentPurpose, sender: string | null, rowStopAt: string | null = null) =>
  smsSendVerdict(f, { purpose, sender, rowStopAt });
const keywordInput = (over: Partial<Parameters<typeof decideStop>[0]> = {}) => ({
  messageSid: "SM1",
  senderPhone: P,
  studioNumber: A,
  recordedMessageSids: new Set<string>(),
  ...over,
});
const startInput = (keywords: SenderKeywordFacts[], agreedPurposes: readonly SmsConsentPurpose[] = BOTH, over: Partial<Parameters<typeof decideStop>[0]> = {}) => ({
  ...keywordInput(over),
  agreedPurposes,
  keywords,
});
const cand = (over: Partial<SuppressionCandidate> = {}): SuppressionCandidate => ({ id: "c1", studio_id: "studio-a", phone: P, sms_opted_out_at: null, ...over });

describe("parse", () => {
  const STOP_FAMILY = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "REVOKE"];
  const WRAPPERS = [
    (w: string) => w,
    (w: string) => w.toLowerCase(),
    (w: string) => `  ${w}  `,
    (w: string) => `\t${w}\n`,
    (w: string) => ` ${w} `,
    (w: string) => w[0] + w.slice(1).toLowerCase(),
  ];

  row("P1", "every STOP family word opts out in any case and with surrounding whitespace; malformed words do not", () => {
    for (const word of STOP_FAMILY) for (const wrap of WRAPPERS) expect(isStopKeyword(wrap(word)), JSON.stringify(wrap(word))).toBe(true);
    for (const body of ["STOPP", "S T O P", "", "   "]) expect(isStopKeyword(body), body).toBe(false);
    for (const nonString of [null, undefined]) expect(isStopKeyword(nonString)).toBe(false);
  });

  row("P1b", "trailing punctuation still opts out; the word must otherwise be the whole body", () => {
    for (const body of ["Stop.", "STOP!", "stop?", "  quit. ", "END!!", "Stop,"]) expect(isStopKeyword(body), body).toBe(true);
    expect(isStopKeyword("STOPP.")).toBe(false);
  });

  row("P1c", "the documented free-text phrases opt out as the whole message or first clause; ambiguous text does not", () => {
    expect(FREE_TEXT_STOP_PHRASES).toHaveLength(13);
    for (const phrase of FREE_TEXT_STOP_PHRASES) {
      const variants = [phrase, phrase.toUpperCase(), `  ${phrase}.  `, `${phrase}!`, `${phrase}, thanks`, `${phrase}. I have a meeting`, `${phrase}\nthanks`];
      for (const body of variants) {
        expect(isStopKeyword(body), JSON.stringify(body)).toBe(true);
        expect(isStartKeyword(body) || isHelpKeyword(body), JSON.stringify(body)).toBe(false);
      }
    }
    for (const body of ["Don't text me", "DON\u2019T TEXT ME", "dont text me"]) expect(isStopKeyword(body), body).toBe(true);
    for (const body of [
      "stop by the front desk",
      "can you stop the 2pm appointment",
      "don't stop texting me",
      "I will stop in at 3",
      "text me later",
      "please stop by at 3",
      "remove me from the 2pm slot",
    ]) expect(isStopKeyword(body), body).toBe(false);
    // KNOWN LIMIT (pinned as current, flip when the list grows): a longer removal request is not matched.
    expect(isStopKeyword("remove me from your list")).toBe(false);
    // The keyword path and the free-text path are separate: a bare keyword is not "free text".
    expect(isFreeTextOptOut("STOP")).toBe(false);
    expect(isFreeTextOptOut(null)).toBe(false);
  });

  row("P2", "START, UNSTOP and YES are neither STOP nor HELP", () => {
    for (const body of ["START", "start", " UnStop ", "YES", "yes"]) {
      expect(isStopKeyword(body), body).toBe(false);
      expect(isHelpKeyword(body), body).toBe(false);
    }
  });

  row("P3", "START and UNSTOP parse as start in any case, with whitespace and punctuation; near-misses do not", () => {
    for (const word of ["START", "UNSTOP"]) {
      for (const wrap of [...WRAPPERS, (w: string) => `${w}!`, (w: string) => `${w.toLowerCase()}.`]) {
        const body = wrap(word);
        expect(isStartKeyword(body), JSON.stringify(body)).toBe(true);
        expect(isStopKeyword(body) || isHelpKeyword(body), JSON.stringify(body)).toBe(false);
      }
    }
    for (const body of ["START NOW", "restart", "STARTED", "", "  "]) expect(isStartKeyword(body), body).toBe(false);
    for (const nonString of [null, undefined]) expect(isStartKeyword(nonString)).toBe(false);
  });

  row("P3b", "YES (any case, with punctuation) is not a START, so it restores nothing", () => {
    for (const body of ["YES", "yes", " Yes! ", "Yes."]) {
      expect(isStartKeyword(body), body).toBe(false);
      expect(isStopKeyword(body) || isHelpKeyword(body), body).toBe(false);
    }
  });

  row("P4", "HELP and INFO parse as HELP, never as STOP or START", () => {
    for (const body of ["HELP", "help", "  Info\n", "INFO"]) {
      expect(isHelpKeyword(body), body).toBe(true);
      expect(isStopKeyword(body) || isStartKeyword(body), body).toBe(false);
    }
  });
});

describe("stop", () => {
  row("S1", "a STOP to A's number refuses every purpose from A even with consent; the waitlist row lookup stays phone-wide", () => {
    const f = facts({ keywords: [stoppedAt(A)] });
    for (const purpose of BOTH) expect(verdict(f, purpose, A)).toEqual({ ok: false, reason: "stopped" });
    expect(isPhoneSuppressedPhoneWide({ candidates: [cand({ id: "p1", sms_opted_out_at: T0 })], phone: "+1 (647) 555-0101" })).toBe(true);
  });

  row("S2", "a STOP from an unknown or unusable phone selects nothing and is not recorded", () => {
    expect(selectHoneSuppressionTargets({ candidates: [cand()], fromPhone: "+16475559999" })).toEqual({ targets: [], alreadyOptedOutCount: 0 });
    expect(selectHoneSuppressionTargets({ candidates: [cand()], fromPhone: "" })).toEqual({ targets: [], alreadyOptedOutCount: 0 });
    expect(selectHoneSuppressionTargets({ candidates: [cand({ phone: null })], fromPhone: P })).toEqual({ targets: [], alreadyOptedOutCount: 0 });
    expect(decideStop(keywordInput({ senderPhone: "" }))).toEqual({ outcome: "nothing_to_stop" });
  });

  row("S3", "'647-555-0101' stored and '+16475550101' inbound are the same person", () => {
    expect(selectHoneSuppressionTargets({ candidates: [cand({ phone: "647-555-0101" })], fromPhone: P }).targets).toEqual([{ id: "c1", studio_id: "studio-a" }]);
  });
});

describe("queue", () => {
  const STAMP = { phone: P, sms_consent_at: "2026-11-01T12:00:00Z", sms_opted_out_at: T0 };

  row("Q1-gate", "the row gate is terminal for a practitioner's or unsourced opt-out; a twilio_stop stamp passes it and the ledger decides", () => {
    for (const smsType of APPOINTMENT_TEXTS) {
      expect(passesConsentGate({ studio: ALL_ON, client: { ...STAMP, sms_opt_out_source: "practitioner" }, smsType })).toEqual({ ok: false, reason: "client_opted_out" });
      expect(passesConsentGate({ studio: ALL_ON, client: STAMP, smsType })).toEqual({ ok: false, reason: "client_opted_out" });
      expect(passesConsentGate({ studio: ALL_ON, client: { ...STAMP, sms_opt_out_source: "twilio_stop" }, smsType }).ok).toBe(true);
      expect(passesConsentGate({ studio: ALL_ON, client: { ...STAMP, sms_opted_out_at: null }, smsType }).ok).toBe(true);
    }
    const ledger = facts({ keywords: [stoppedAt(A)] });
    for (const purpose of BOTH) expect(verdict(ledger, purpose, A)).toEqual({ ok: false, reason: "stopped" });
  });

  row("Q2", "facts read before a STOP would send; facts read after refuse, on first fire and on a retry; a START lifts it again", () => {
    expect(verdict(facts(), "appointment_reminders", A), "the hazard: facts read before the STOP").toEqual({ ok: true });
    const afterStop = facts({ keywords: [stoppedAt(A)] });
    for (let fire = 0; fire < 2; fire++) expect(verdict(afterStop, "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
    expect(verdict(facts({ keywords: [stoppedAt(A, T0, at(1000))] }), "appointment_reminders", A)).toEqual({ ok: true });
  });

  describe("Q3 waitlist lookup after a STOP", () => {
    const saved = { from: process.env.TWILIO_FROM_NUMBER, svc: process.env.TWILIO_MESSAGING_SERVICE_SID };
    afterEach(() => {
      for (const [k, v] of [
        ["TWILIO_FROM_NUMBER", saved.from],
        ["TWILIO_MESSAGING_SERVICE_SID", saved.svc],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const adminWith = (keywords: SenderKeywordFacts[] | "error") =>
      ({
        rpc: async () =>
          keywords === "error"
            ? { data: null, error: { code: "XX000" } }
            : {
                data: {
                  phone: P,
                  purposes: [],
                  unworded_consent: false,
                  keywords: keywords.map((k) => ({ sender: k.sender, last_stop_at: k.lastStopAt, last_start_at: k.lastStartAt })),
                },
                error: null,
              },
      }) as never;
    const ask = async (keywords: SenderKeywordFacts[] | "error") => {
      process.env.TWILIO_FROM_NUMBER = A;
      delete process.env.TWILIO_MESSAGING_SERVICE_SID;
      return lookupPhoneWideSuppression(adminWith(keywords), P);
    };

    row("Q3", "suppressed by a STOP at ANY number, even one a START lifted (waitlist is terminal), unknown when unreadable", async () => {
      expect(await ask([stoppedAt(A)])).toEqual({ ok: true, suppressed: true });
      expect(await ask([stoppedAt(A, T0, at(1000))])).toEqual({ ok: true, suppressed: true });
      expect(await ask([stoppedAt(B)])).toEqual({ ok: true, suppressed: true });
      expect(await ask([])).toEqual({ ok: true, suppressed: false });
      expect(await ask("error")).toEqual({ ok: false });
    });
  });
});

describe("duplicate", () => {
  row("D1", "the same STOP twice: the second row selection finds nothing new, so no second stamp and no second audit row", () => {
    const rows = [cand({ id: "a" })];
    expect(selectHoneSuppressionTargets({ candidates: rows, fromPhone: P }).targets).toHaveLength(1);
    const afterFirst = rows.map((r) => ({ ...r, sms_opted_out_at: T0 }));
    expect(selectHoneSuppressionTargets({ candidates: afterFirst, fromPhone: P })).toEqual({ targets: [], alreadyOptedOutCount: 1 });
  });

  row("D1-ledger", "one ledger event per MessageSid: recorded, then duplicate; no sid still records; unusable phone is nothing_to_stop; unknown To is recorded", () => {
    expect(decideStop(keywordInput())).toEqual({ outcome: "recorded" });
    expect(decideStop(keywordInput({ recordedMessageSids: new Set(["SM1"]) }))).toEqual({ outcome: "duplicate" });
    expect(decideStop(keywordInput({ messageSid: null }))).toEqual({ outcome: "recorded" });
    expect(decideStop(keywordInput({ senderPhone: "" }))).toEqual({ outcome: "nothing_to_stop" });
    expect(decideStop(keywordInput({ studioNumber: null }))).toEqual({ outcome: "recorded" });
  });

  row("D2", "a duplicate START: same MessageSid is a duplicate, a new one is a noop; nothing restored, verdict unchanged", () => {
    const restoredState = [stoppedAt(A, T0, at(1000))];
    const before = verdict(facts({ keywords: restoredState }), "appointment_reminders", A);
    expect(decideStart(startInput(restoredState, BOTH, { recordedMessageSids: new Set(["SM1"]) }))).toEqual({ outcome: "duplicate", restoredPurposes: [] });
    expect(decideStart(startInput(restoredState, BOTH, { messageSid: "SM2" }))).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(verdict(facts({ keywords: restoredState }), "appointment_reminders", A)).toEqual(before);
    expect(before).toEqual({ ok: true });
  });

  row("D3", "a redelivered STOP whose first delivery failed re-stops after a later START (accepted); a recorded one is a duplicate", () => {
    const afterStart = [stoppedAt(A, T0, at(1000))];
    expect(verdict(facts({ keywords: afterStart }), "appointment_reminders", A)).toEqual({ ok: true });
    // First delivery failed (500): the MessageSid is not in the ledger, so the redelivery is processed now, AFTER the START.
    expect(decideStop(keywordInput({ messageSid: "SM-retry", recordedMessageSids: new Set() }))).toEqual({ outcome: "recorded" });
    const afterRedelivery = [stoppedAt(A, at(2000), at(1000))];
    expect(verdict(facts({ keywords: afterRedelivery }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
    // Had the first delivery been recorded, the redelivery changes nothing.
    expect(decideStop(keywordInput({ messageSid: "SM-retry", recordedMessageSids: new Set(["SM-retry"]) }))).toEqual({ outcome: "duplicate" });
  });
});

describe("start", () => {
  const STOPPED_A = [stoppedAt(A)];
  const RESTORED_A = [stoppedAt(A, T0, at(1000))];

  row("T1", "START to A restores both agreed purposes; stopped before, ok for both after", () => {
    expect(decideStart(startInput(STOPPED_A))).toEqual({ outcome: "restored", restoredPurposes: [...BOTH] });
    for (const purpose of BOTH) {
      expect(verdict(facts({ keywords: STOPPED_A }), purpose, A)).toEqual({ ok: false, reason: "stopped" });
      expect(verdict(facts({ keywords: RESTORED_A }), purpose, A)).toEqual({ ok: true });
    }
  });

  row("T2", "START never grants a purpose the client did not agree to", () => {
    const confirmationsOnly = ["appointment_confirmations"] as const;
    expect(decideStart(startInput(STOPPED_A, confirmationsOnly))).toEqual({ outcome: "restored", restoredPurposes: ["appointment_confirmations"] });
    const f = facts({ purposes: [...confirmationsOnly], keywords: RESTORED_A });
    expect(verdict(f, "appointment_confirmations", A)).toEqual({ ok: true });
    expect(verdict(f, "appointment_reminders", A)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
    expect(decideStart(startInput(STOPPED_A, []))).toEqual({ outcome: "restored", restoredPurposes: [] });
    expect(verdict(facts({ purposes: [], keywords: RESTORED_A }), "appointment_confirmations", A)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
  });

  row("T3", "no elapsed-time reset: any gap restores; the same instant stays stopped; decideStart has no clock; the migration has no interval", () => {
    const MIN = 60_000;
    for (const gap of [1, 9 * MIN + 59_000, 10 * MIN, 10 * MIN + 1000, 30 * 24 * 60 * MIN]) {
      expect(verdict(facts({ keywords: [stoppedAt(A, T0, at(gap))] }), "appointment_reminders", A), `gap ${gap} ms`).toEqual({ ok: true });
    }
    expect(verdict(facts({ keywords: [stoppedAt(A, T0, T0)] }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
    expect(decideStart.length).toBe(1);
    const code = readFileSync(join(process.cwd(), "supabase/migrations/0410_sms_stop_start_ledger.sql"), "utf8")
      .split("\n")
      .map((line) => line.replace(/--.*$/, ""))
      .join("\n");
    expect(code).not.toMatch(/\binterval\b|\bminutes?\b/i);
  });

  row("T4", "START with nothing to restore is a noop: never stopped, already restored, or stopped only elsewhere", () => {
    expect(decideStart(startInput([]))).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(decideStart(startInput(RESTORED_A))).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(decideStart(startInput([stoppedAt(B)]))).toEqual({ outcome: "noop", restoredPurposes: [] });
  });

  row("T5", "consent follows the number: P2 has none before or after START; an old row-only consent asks again; an unusable phone is invalid", () => {
    for (const keywords of [[], [stoppedAt(A, T0, at(1000))]]) {
      expect(verdict(facts({ phone: P2, purposes: [], keywords }), "appointment_reminders", A)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
    }
    expect(verdict(facts({ phone: P2, purposes: [], unwordedConsent: true }), "appointment_reminders", A)).toEqual({ ok: false, reason: "needs_fresh_consent" });
    expect(verdict(facts({ phone: null }), "appointment_reminders", A)).toEqual({ ok: false, reason: "invalid_phone" });
  });
});

describe("wrong-studio", () => {
  row("W1", "STOP to A refuses A for every purpose and leaves B ok; the ledger holds only (A, P)", () => {
    const f = facts({ keywords: [stoppedAt(A)] });
    for (const purpose of BOTH) {
      expect(verdict(f, purpose, A)).toEqual({ ok: false, reason: "stopped" });
      expect(verdict(f, purpose, B)).toEqual({ ok: true });
    }
    expect(f.keywords.map((k) => k.sender)).toEqual([A]);
    expect(stopBlocks(f.keywords, B)).toBe(false);
  });

  row("W1-record", "the row record stays phone-wide, but B's appointment send is decided by the ledger, not the stamp", () => {
    const rows = [cand({ id: "a", studio_id: "studio-a" }), cand({ id: "b", studio_id: "studio-b" })];
    expect(selectHoneSuppressionTargets({ candidates: rows, fromPhone: P }).targets.map((t) => t.studio_id).sort()).toEqual(["studio-a", "studio-b"]);
    const stamped = { phone: P, sms_consent_at: "2026-11-01T12:00:00Z", sms_opted_out_at: T0 };
    const studioB = { ...ALL_ON, id: "studio-b" };
    expect(passesConsentGate({ studio: studioB, client: { ...stamped, sms_opt_out_source: "twilio_stop" }, smsType: "reminder_24h" }).ok).toBe(true);
    expect(verdict(facts({ keywords: [stoppedAt(A)] }), "appointment_reminders", B)).toEqual({ ok: true });
    expect(passesConsentGate({ studio: studioB, client: { ...stamped, sms_opt_out_source: "practitioner" }, smsType: "reminder_24h" })).toEqual({
      ok: false,
      reason: "client_opted_out",
    });
  });

  row("W2", "START to B's number is a noop and A stays stopped", () => {
    const keywords = [stoppedAt(A)];
    expect(decideStart(startInput(keywords, BOTH, { studioNumber: B }))).toEqual({ outcome: "noop", restoredPurposes: [] });
    for (const purpose of BOTH) expect(verdict(facts({ keywords }), purpose, A)).toEqual({ ok: false, reason: "stopped" });
  });

  row("W3", "START from another phone restores nothing for it and leaves P stopped; an unusable sender restores nothing", () => {
    const keywordsOfP = [stoppedAt(A)];
    expect(decideStart(startInput([], [], { senderPhone: P2 }))).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(decideStart(startInput(keywordsOfP, BOTH, { senderPhone: "" }))).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(verdict(facts({ keywords: keywordsOfP }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
  });

  row("W5", "a START to the wrong number returns no consent and restores nothing", () => {
    const result = decideStart(startInput([stoppedAt(A)], [], { studioNumber: B }));
    expect(result).toEqual({ outcome: "noop", restoredPurposes: [] });
    expect(Object.keys(result).sort()).toEqual(["outcome", "restoredPurposes"]);
  });

  row("W7", "TODAY: with an unknown outbound sender any standing STOP blocks; a START to the stopped number lifts it; a named sender scopes", () => {
    expect(currentSmsSender({ TWILIO_MESSAGING_SERVICE_SID: "MG1", TWILIO_FROM_NUMBER: A })).toBeNull();
    expect(currentSmsSender({ TWILIO_FROM_NUMBER: A })).toBe(A);
    expect(stopBlocks([stoppedAt(B)], null)).toBe(true);
    expect(stopBlocks([stoppedAt(B, T0, at(1000))], null)).toBe(false);
    expect(stopBlocks([stoppedAt(B)], A)).toBe(false);
  });
});

describe("legacy and carrier STOPs", () => {
  const LEGACY = (stopAt = T0) => [stoppedAt(null, stopAt)];

  row("L1", "a null-sender STOP blocks every sender; START cannot lift it; only a later worded consent for that purpose does, for that studio only", () => {
    const stopped = facts({ keywords: LEGACY() });
    for (const sender of [A, B, null]) expect(verdict(stopped, "appointment_reminders", sender)).toEqual({ ok: false, reason: "stopped" });
    // START to any number is a noop: no stop stands ON that number.
    for (const studioNumber of [A, B]) expect(decideStart(startInput(LEGACY(), BOTH, { studioNumber }))).toEqual({ outcome: "noop", restoredPurposes: [] });
    // Consent AFTER the STOP lifts it, for that purpose only.
    // An UNVERIFIED later consent (the booking form proves nothing about who holds the phone) lifts nothing.
    const unverified = facts({ keywords: LEGACY(), consentAt: { appointment_reminders: at(5000) } });
    for (const purpose of BOTH) expect(verdict(unverified, purpose, A)).toEqual({ ok: false, reason: "stopped" });
    // A VERIFIED later consent lifts that purpose only.
    const reconsented = facts({ keywords: LEGACY(), consentAt: { appointment_reminders: at(5000) }, verifiedConsentAt: { appointment_reminders: at(5000) } });
    expect(verdict(reconsented, "appointment_reminders", A)).toEqual({ ok: true });
    expect(verdict(reconsented, "appointment_confirmations", A)).toEqual({ ok: false, reason: "stopped" });
    // A verified consent for ANOTHER purpose lifts nothing for reminders.
    expect(verdict(facts({ keywords: LEGACY(), verifiedConsentAt: { appointment_confirmations: at(5000) } }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
    // Before the STOP, at the same instant, or only an old row-only consent: still blocked.
    expect(verdict(facts({ keywords: LEGACY(), verifiedConsentAt: { appointment_reminders: at(-5000) } }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
    expect(verdict(facts({ keywords: LEGACY(), verifiedConsentAt: { appointment_reminders: T0 } }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
    expect(verdict(facts({ purposes: [], unwordedConsent: true, keywords: LEGACY() }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
    // Another studio's facts carry no later consent, so it stays blocked while the first studio sends.
    expect(verdict(facts({ keywords: LEGACY() }), "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
  });

  describe("L2 provider 21610", () => {
    const saved = { from: process.env.TWILIO_FROM_NUMBER, svc: process.env.TWILIO_MESSAGING_SERVICE_SID };
    afterEach(() => {
      for (const [k, v] of [
        ["TWILIO_FROM_NUMBER", saved.from],
        ["TWILIO_MESSAGING_SERVICE_SID", saved.svc],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    row("L2", "a 21610 refusal records one sender-level STOP for (sender, phone); nothing else does; a failed write never throws", async () => {
      process.env.TWILIO_FROM_NUMBER = A;
      delete process.env.TWILIO_MESSAGING_SERVICE_SID;
      const rpc = vi.fn(async () => ({ data: "recorded", error: null }));
      const admin = { rpc } as never;
      await noteProviderOptOut(admin, P, { ok: false, providerErrorCode: 21610 }, A);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith("record_sms_provider_stop", expect.objectContaining({ p_sender: A, p_phone: P }));

      rpc.mockClear();
      await noteProviderOptOut(admin, P, { ok: true }, A);
      await noteProviderOptOut(admin, P, { ok: false, providerErrorCode: 21211 }, A);
      await noteProviderOptOut(admin, P, { ok: false }, A);
      expect(rpc).not.toHaveBeenCalled();

      const failing = { rpc: async () => { throw new Error("db down"); } } as never;
      await expect(noteProviderOptOut(failing, P, { ok: false, providerErrorCode: 21610 }, A)).resolves.toBeUndefined();

      // The sender is the studio's own number, never the environment's. An unknown sender is recorded without one (it blocks every sender).
      process.env.TWILIO_MESSAGING_SERVICE_SID = "MG1";
      rpc.mockClear();
      await noteProviderOptOut(admin, P, { ok: false, providerErrorCode: 21610 }, B);
      expect(rpc).toHaveBeenCalledWith("record_sms_provider_stop", expect.objectContaining({ p_sender: B, p_phone: P }));
      rpc.mockClear();
      await noteProviderOptOut(admin, P, { ok: false, providerErrorCode: 21610 }, null);
      expect(rpc).toHaveBeenCalledWith("record_sms_provider_stop", expect.objectContaining({ p_sender: null, p_phone: P }));

      // Once recorded: X blocked, another number unaffected, START to X lifts it.
      const recorded = facts({ keywords: [stoppedAt(A)] });
      expect(verdict(recorded, "appointment_reminders", A)).toEqual({ ok: false, reason: "stopped" });
      expect(verdict(recorded, "appointment_reminders", B)).toEqual({ ok: true });
      expect(decideStart(startInput([stoppedAt(A)]))).toMatchObject({ outcome: "restored" });
      expect(verdict(facts({ keywords: [stoppedAt(A, T0, at(1000))] }), "appointment_reminders", A)).toEqual({ ok: true });
    });
  });

  row("L2b", "21610 after a verified consent that lifted a legacy STOP records a NEW sender STOP; the verdict blocks again (no failing-send loop)", () => {
    const blocked = { ok: false, reason: "stopped" } as const;
    const consent = at(5000);
    const lifted = facts({ keywords: [stoppedAt(null)], verifiedConsentAt: { appointment_reminders: consent } });
    expect(verdict(lifted, "appointment_reminders", A)).toEqual({ ok: true });
    // The provider refuses (21610) AFTER the consent: a new STOP on sender A, newer than the consent.
    const again = facts({ keywords: [stoppedAt(null), stoppedAt(A, at(9000))], verifiedConsentAt: { appointment_reminders: consent } });
    expect(verdict(again, "appointment_reminders", A)).toEqual(blocked);
    // A verified consent does not lift a sender-level STOP; another number is unaffected; START to A lifts it.
    expect(verdict(again, "appointment_reminders", B)).toEqual({ ok: true });
    expect(verdict(facts({ keywords: [stoppedAt(null), stoppedAt(A, at(9000), at(9500))], verifiedConsentAt: { appointment_reminders: consent } }), "appointment_reminders", A)).toEqual({ ok: true });
  });

  row("L3", "a row-only STOP stamp blocks every sender; a later same-sender START or later worded consent lifts it; earlier ones do not", () => {
    const stamp = T0;
    const blocked = { ok: false, reason: "stopped" } as const;
    // Ledger silent: the stamp alone blocks, for any sender and an unknown one.
    for (const sender of [A, B, null]) expect(verdict(facts(), "appointment_reminders", sender, stamp)).toEqual(blocked);
    // No stamp: sends (the control).
    expect(verdict(facts(), "appointment_reminders", A, null)).toEqual({ ok: true });
    // A START to A later than the stamp lifts it for A, not for B.
    const laterStartA = facts({ keywords: [{ sender: A, lastStopAt: null, lastStartAt: at(1000) }] });
    expect(verdict(laterStartA, "appointment_reminders", A, stamp)).toEqual({ ok: true });
    expect(verdict(laterStartA, "appointment_reminders", B, stamp)).toEqual(blocked);
    // A START before the stamp does not.
    expect(verdict(facts({ keywords: [{ sender: A, lastStopAt: null, lastStartAt: at(-1000) }] }), "appointment_reminders", A, stamp)).toEqual(blocked);
    // A worded consent later than the stamp lifts it for that purpose; an earlier one does not.
    expect(verdict(facts({ verifiedConsentAt: { appointment_reminders: at(5000) } }), "appointment_reminders", A, stamp)).toEqual({ ok: true });
    expect(verdict(facts({ verifiedConsentAt: { appointment_reminders: at(-5000) } }), "appointment_reminders", A, stamp)).toEqual(blocked);
    // An unverified later consent lifts nothing.
    expect(verdict(facts({ consentAt: { appointment_reminders: at(5000) } }), "appointment_reminders", A, stamp)).toEqual(blocked);
    // An unreadable stamp time fails closed.
    expect(rowStopStands([], A, "not-a-date")).toBe(true);
    expect(verdict(facts(), "appointment_reminders", A, "not-a-date")).toEqual(blocked);
  });

  row("L3b", "a row-only stamp: START is a noop and the stamp still blocks; only a later worded consent lifts it, for that purpose", () => {
    const stamp = T0;
    const blocked = { ok: false, reason: "stopped" } as const;
    // START to the studio's number with an empty ledger writes nothing: the writer sees no STOP standing on (number, phone).
    expect(decideStart(startInput([]))).toEqual({ outcome: "noop", restoredPurposes: [] });
    // So the ledger stays empty and the stamp keeps blocking, for every purpose and sender.
    for (const purpose of BOTH) for (const sender of [A, B]) expect(verdict(facts(), purpose, sender, stamp)).toEqual(blocked);
    // A worded consent for ONE purpose recorded after the stamp lifts that purpose only.
    const unverified = facts({ consentAt: { appointment_reminders: at(5000) } });
    for (const purpose of BOTH) expect(verdict(unverified, purpose, A, stamp)).toEqual(blocked);
    const reconsented = facts({ consentAt: { appointment_reminders: at(5000) }, verifiedConsentAt: { appointment_reminders: at(5000) } });
    expect(verdict(reconsented, "appointment_reminders", A, stamp)).toEqual({ ok: true });
    expect(verdict(reconsented, "appointment_confirmations", A, stamp)).toEqual(blocked);
    // An earlier consent, or one at the same instant, does not.
    for (const when of [at(-5000), stamp]) expect(verdict(facts({ verifiedConsentAt: { appointment_reminders: when } }), "appointment_reminders", A, stamp)).toEqual(blocked);
  });
});

describe("matrix integrity", () => {
  const byStatus = (s: MatrixRow["status"]) => MATRIX.filter((r) => r.status === s);

  it("ids are unique", () => {
    expect(new Set(MATRIX.map((r) => r.id)).size).toBe(MATRIX.length);
  });

  it("every executable row has a case in this file, and every case belongs to an executable row", () => {
    expect([...executed].sort()).toEqual(byStatus("executable").map((r) => r.id).sort());
  });

  it("waiting rows name their seams, ruling rows state their question, covered rows cite a test", () => {
    for (const r of MATRIX) {
      expect(r.expect.length, `${r.id} expect`).toBeGreaterThan(0);
      if (r.status === "waiting-on-pr5" || r.status === "waiting-on-pr1-head") expect(r.seams?.length, `${r.id} seams`).toBeGreaterThan(0);
      if (r.status === "needs-sam-ruling") expect(r.ambiguity, `${r.id} ambiguity`).toBeTruthy();
      if (r.status === "covered-elsewhere") expect(r.coveredBy?.length, `${r.id} coveredBy`).toBeGreaterThan(0);
    }
  });

  it("every cited test exists: the file is real and, when a title is quoted, the title is in it", () => {
    for (const r of MATRIX) {
      for (const entry of r.coveredBy ?? []) {
        const [path, quoted] = entry.split(" > ");
        const src = readFileSync(join(process.cwd(), path), "utf8");
        if (quoted) {
          const title = quoted.replace(/^'/, "").replace(/'$/, "");
          expect(src.includes(title), `${r.id}: ${path} lacks "${title}"`).toBe(true);
        }
      }
    }
  });

  it("every row a PR5 seam claims to serve exists (a waiting row, or a TODAY characterization PR5 replaces)", () => {
    const ids = new Set(MATRIX.map((r) => r.id));
    for (const seam of PR5_SEAMS) for (const id of seam.for) expect(ids.has(id), `${seam.name} -> ${id}`).toBe(true);
  });
});

describe("waiting on the new PR1 head, PR5 or Sam", () => {
  for (const r of MATRIX.filter((x) => x.status === "waiting-on-pr1-head" || x.status === "waiting-on-pr5" || x.status === "needs-sam-ruling")) {
    it.todo(`${r.id} [${r.status}] ${r.title} :: ${(r.seams ?? [r.ambiguity ?? ""])[0]}`);
  }
});
