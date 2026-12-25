import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/sender-account-read");
vi.mock("@/app/text-consent/[token]/actions", () => ({ confirmTextConsentFormAction: vi.fn() }));
import { TextConsentDone } from "@/app/text-consent/[token]/TextConsentForm";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { WAITLIST_SMS_NOTICE_LINES, appointmentSmsConsentText, smsConsentShown, type SmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { decideStart, decideStop, smsSendVerdict, type SenderKeywordFacts, type SmsPermissionFacts } from "@/lib/sms/consent-ledger";
import { noteProviderOptOut, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
import {
  HELD_WAITLIST_SMS_NOTICE_LINES,
  heldConsentText,
  sharedNumberHoldDay,
  sharedNumberHoldOn,
  sharedNumberStartException,
  sharedNumberStopException,
  smsConsentTextSeen,
  smsWordingShown,
  startHasNoEffectYet,
  stopRecords,
  studioTextingName,
} from "@/lib/sms/shared-number-hold";

const SHARED = "+16045550100";
const A = "+18885550111";
const B = "+18885550122";
const CLIENT = "+16475550133";
const DAY = "2027-01-24";
const BEFORE = new Date("2027-01-24T07:59:59Z");
const FROM_THE_DAY = new Date("2027-01-24T08:00:00Z");
const ENV = { TWILIO_FROM_NUMBER: SHARED, HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: DAY };

describe("the day comes from one setting, and nothing readable keeps the hold on", () => {
  it.each([undefined, "", "  ", "24-01-2027", "2027-1-24", "2027-02-30", "2027-01-24T00:00:00Z", "tomorrow", "never"])("%s: no day, hold on", (raw) => {
    const env = { ...ENV, HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: raw };
    expect(sharedNumberHoldDay(env)).toBeNull();
    expect(sharedNumberHoldOn(env, new Date("2099-01-01T00:00:00Z"))).toBe(true);
  });
  it("a real day ends the hold at its midnight in the Pacific time zone", () => {
    expect(sharedNumberHoldDay(ENV)).toBe(DAY);
    expect(sharedNumberHoldOn(ENV, BEFORE)).toBe(true);
    expect(sharedNumberHoldOn(ENV, FROM_THE_DAY)).toBe(false);
  });
});

describe("what a STOP and a START do before the day", () => {
  it("a STOP to the shared number names no number, so it blocks all of them; one to a studio's own number also stops the shared one", () => {
    expect(stopRecords(SHARED, ENV, BEFORE)).toEqual([{ sender: null, idSuffix: "" }]);
    expect(stopRecords(A, ENV, BEFORE)).toEqual([{ sender: SHARED, idSuffix: "shared" }, { sender: A, idSuffix: "" }]);
    for (const to of [SHARED, A]) expect(stopRecords(to, ENV, FROM_THE_DAY)).toEqual([{ sender: to, idSuffix: "" }]);
  });
  it("a START to the shared number has no effect; one to a studio's own number works", () => {
    expect(startHasNoEffectYet(SHARED, ENV, BEFORE)).toBe(true);
    expect(startHasNoEffectYet(A, ENV, BEFORE)).toBe(false);
    expect(startHasNoEffectYet(SHARED, ENV, FROM_THE_DAY)).toBe(false);
  });
  it.each([undefined, "", "not a number"])("with no usable shared number set (%s), every number may be it: the stricter side", (from) => {
    const env = { ...ENV, TWILIO_FROM_NUMBER: from };
    expect(stopRecords(A, env, BEFORE)).toEqual([{ sender: null, idSuffix: "" }]);
    expect(startHasNoEffectYet(A, env, BEFORE)).toBe(true);
  });
  it("an unusable number the message came to is treated the same way", () => {
    expect(stopRecords("", ENV, BEFORE)).toEqual([{ sender: null, idSuffix: "" }]);
    expect(startHasNoEffectYet(null, ENV, BEFORE)).toBe(true);
  });
});

type Message = { kind: "stop" | "start"; to: string | null };
const MESSAGES: Message[] = [
  ...[SHARED, A, B].flatMap((to) => [{ kind: "stop", to } as const, { kind: "start", to } as const]),
  { kind: "stop", to: null },
];
function sequences(longest: number): Message[][] {
  let last: Message[][] = [[]];
  const all = [...last];
  for (let length = 1; length <= longest; length += 1) {
    last = last.flatMap((s) => MESSAGES.map((m) => [...s, m]));
    all.push(...last);
  }
  return all;
}
const facts = (keywords: SenderKeywordFacts[]): SmsPermissionFacts => ({ phone: CLIENT, purposes: ["appointment_reminders"], unwordedConsent: false, keywords });
function ledgerAfter(messages: Message[], dayPassesAt: number, env: Record<string, string | undefined>): SenderKeywordFacts[] {
  const ledger = new Map<string | null, SenderKeywordFacts>();
  messages.forEach((m, i) => {
    const at = new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString();
    const now = i < dayPassesAt ? BEFORE : FROM_THE_DAY;
    const input = { messageSid: null, senderPhone: CLIENT, studioNumber: m.to, recordedMessageSids: new Set<string>() };
    if (m.kind === "stop") {
      if (decideStop(input).outcome !== "recorded") throw new Error("a STOP was not recorded");
      for (const { sender } of stopRecords(m.to, env, now)) ledger.set(sender, { sender, lastStopAt: at, lastStartAt: ledger.get(sender)?.lastStartAt ?? null });
      return;
    }
    if (startHasNoEffectYet(m.to, env, now)) return;
    if (decideStart({ ...input, agreedPurposes: ["appointment_reminders"], keywords: [...ledger.values()] }).outcome !== "restored") return;
    ledger.set(m.to, { sender: m.to, lastStopAt: ledger.get(m.to)!.lastStopAt, lastStartAt: at });
  });
  return [...ledger.values()];
}
const mayText = (keywords: SenderKeywordFacts[], sender: string) => smsSendVerdict(facts(keywords), { purpose: "appointment_reminders", sender }).ok;

describe("the hold is only ever stricter for a client than the lasting rule", () => {
  const LASTING = { ...ENV, HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2026-01-01" };
  const all = sequences(4);
  it("in every order of up to four messages, with the day passing anywhere between them", () => {
    let stricter = 0;
    for (const messages of all) {
      const lasting = ledgerAfter(messages, 0, LASTING);
      for (let day = 0; day <= messages.length; day += 1) {
        const held = ledgerAfter(messages, day, ENV);
        for (const sender of [SHARED, A, B]) {
          const [withHold, without] = [mayText(held, sender), mayText(lasting, sender)];
          if (withHold && !without) throw new Error(`texts from ${sender} only with the hold: ${JSON.stringify(messages)}, day before message ${day}`);
          if (!withHold && without) stricter += 1;
        }
      }
    }
    expect(all).toHaveLength(1 + 7 + 7 ** 2 + 7 ** 3 + 7 ** 4);
    expect(stricter).toBeGreaterThan(0);
  });
  it("a STOP sent to the shared number before the day stops every number, and no later message changes that", () => {
    for (const later of sequences(3)) {
      const messages: Message[] = [{ kind: "stop", to: SHARED }, ...later];
      for (let day = 1; day <= messages.length; day += 1) {
        for (const sender of [SHARED, A, B]) expect(mayText(ledgerAfter(messages, day, ENV), sender)).toBe(false);
      }
    }
  });
  it("from the day on, a STOP and a START to the shared number act on that number only", () => {
    const stop: Message = { kind: "stop", to: SHARED };
    expect([SHARED, A, B].map((s) => mayText(ledgerAfter([stop], 0, ENV), s))).toEqual([false, true, true]);
    expect([SHARED, A, B].map((s) => mayText(ledgerAfter([stop, { kind: "start", to: SHARED }], 0, ENV), s))).toEqual([true, true, true]);
  });
});

describe("the ledger writes", () => {
  const admin = (answers: Array<{ data: unknown; error: unknown }>) => {
    const calls: Array<{ fn: string; sender: unknown; sid: unknown }> = [];
    const db = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, sender: args.p_sender, sid: args.p_message_sid });
        return answers[calls.length - 1] ?? { data: "recorded", error: null };
      },
    } as unknown as SupabaseClient;
    return { db, calls };
  };
  const stop = (db: SupabaseClient, sender: string) => recordSmsKeyword(db, { sender, phone: CLIENT, kind: "stop", messageSid: "SM1" });
  beforeEach(() => {
    vi.stubEnv("TWILIO_FROM_NUMBER", SHARED);
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "");
  });
  afterEach(() => vi.unstubAllEnvs());
  it("own number: the shared number first, under its own id, then the number itself under the message's id", async () => {
    const { db, calls } = admin([]);
    expect(await stop(db, A)).toBe("recorded");
    expect(calls.map((c) => [c.sender, c.sid])).toEqual([[SHARED, "SM1shared"], [A, "SM1"]]);
  });
  it("a retry after a lost answer finishes the second write", async () => {
    const { db, calls } = admin([{ data: "duplicate", error: null }]);
    expect(await stop(db, A)).toBe("recorded");
    expect(calls).toHaveLength(2);
  });
  it("if the first write fails, the message's own id stays unrecorded, so its rows are held and Twilio sends it again", async () => {
    const { db, calls } = admin([{ data: null, error: { code: "08006" } }]);
    expect(await stop(db, A)).toBe("error");
    expect(calls.map((c) => c.sid)).toEqual(["SM1shared"]);
  });
  it("shared number: one write, with no sender", async () => {
    const { db, calls } = admin([]);
    await stop(db, SHARED);
    expect(calls.map((c) => [c.sender, c.sid])).toEqual([[null, "SM1"]]);
  });
  it("an opt-out Twilio reports on a send (21610) is recorded the same way", async () => {
    const { db, calls } = admin([]);
    await noteProviderOptOut(db, CLIENT, { ok: false, providerErrorCode: 21610 }, A);
    await noteProviderOptOut(db, CLIENT, { ok: false, providerErrorCode: 21610 }, SHARED);
    expect(calls.map((c) => [c.fn, c.sender])).toEqual([
      ["record_sms_provider_stop", SHARED], ["record_sms_provider_stop", A], ["record_sms_provider_stop", null],
    ]);
  });
});

describe("which words a client sees", () => {
  const STUDIO = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const own = { data: [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: A }], error: null };
  const none = { data: [], error: null };
  const request = (state: string) => ({ data: { state, request_id: "r-1", requested_at: "2026-12-21T12:00:00+00:00", reason: null }, error: null });
  const notRequested = { data: { state: "not_requested" }, error: null };
  const missing = (fn: string) => ({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}(p_studio_id) in the schema cache`, hint: null } });
  const account = (owner: string | null) => ({ data: [{ studio_id: STUDIO, account_owner: owner, account_sid: owner === "hone" ? `AC${"5".repeat(32)}` : null, account_country: "CA", account_state: owner === "hone" ? "active" : null }], error: null });
  type Answers = { own: unknown; request: unknown; stored?: unknown };
  const admin = (answers: Answers) =>
    ({ rpc: async (fn: string) => (fn === "resolve_approved_studio_sms_sender" ? answers.own : fn === "studio_sms_sender_account" ? answers.stored ?? none : answers.request) }) as unknown as SupabaseClient;
  const shown = (answers: Answers, env: Record<string, string | undefined>, now = BEFORE) =>
    smsWordingShown(
      admin(answers), STUDIO, "Glow Studio", { ...ENV, ...env }, now,
    );
  const TODAY = { consent: heldConsentText("Glow Studio"), waitlistLines: HELD_WAITLIST_SMS_NOTICE_LINES };
  const NEW = { consent: appointmentSmsConsentText("Glow Studio"), waitlistLines: WAITLIST_SMS_NOTICE_LINES };
  const listed = { HONE_SMS_STUDIO_ALLOWLIST: STUDIO };
  // Older account: today's words, before the day and after it. New account: the new words.
  it.each<[string, Answers, Record<string, string | undefined>, "shared" | "older" | "new"]>([
    ["listed for the shared number", { own: none, request: notRequested }, listed, "shared"],
    ["approved for the shared number", { own: none, request: request("approved") }, {}, "shared"],
    ["its own approved number is on the older account", { own, request: notRequested, stored: account("legacy") }, {}, "older"],
    ["listed, and its own approved number is on the older account", { own, request: notRequested, stored: account("legacy") }, listed, "older"],
    ["its own number on the older account waits for approval", { own: none, request: notRequested, stored: account("legacy") }, {}, "older"],
    ["its own approved number is on a new account", { own, request: notRequested, stored: account("hone") }, {}, "new"],
    ["listed, and its own number on a new account is approved", { own, request: notRequested, stored: account("hone") }, listed, "new"],
    ["listed, and its own number on a new account still waits", { own: none, request: notRequested, stored: account("hone") }, listed, "shared"],
    ["a new studio whose number waits", { own: none, request: notRequested, stored: account("hone") }, {}, "new"],
    ["nobody recorded the number's account", { own, request: notRequested, stored: account(null) }, {}, "older"],
    ["the number's account cannot be read", { own, request: notRequested, stored: { data: null, error: { code: "57014", message: "timeout" } } }, {}, "older"],
    ["on neither", { own: none, request: notRequested }, { HONE_SMS_STUDIO_ALLOWLIST: OTHER }, "new"],
    ["still waiting for the shared number", { own: none, request: request("awaiting_approval") }, {}, "shared"],
    ["a malformed list", { own: none, request: notRequested }, { HONE_SMS_STUDIO_ALLOWLIST: "nope" }, "shared"],
    ["an unreadable request", { own: none, request: { data: null, error: { code: "57014", message: "timeout" } } }, {}, "shared"],
    ["the migrations not applied yet", { own: missing("resolve_approved_studio_sms_sender"), request: missing("studio_sms_shared_number_state") }, {}, "shared"],
  ])("%s", async (_name, answers, env, on) => {
    const words = on === "new" ? NEW : TODAY;
    expect(await shown(answers, env)).toEqual({ ...words, held: on === "shared" });
    expect(await shown(answers, env, FROM_THE_DAY)).toEqual({ ...words, held: false });
  });
  // null: the pages a text links to stay the ones of production 0066ba594c (tests/app/older-account-pages.test.ts).
  it.each<[string, Answers, Record<string, string | undefined>, string | null]>([
    ["on the shared number", { own: none, request: notRequested }, listed, null],
    ["its own number is on the older account", { own, request: notRequested, stored: account("legacy") }, {}, null],
    ["nobody recorded the number's account", { own, request: notRequested, stored: account(null) }, {}, null],
    ["the number's account cannot be read", { own, request: notRequested, stored: { data: null, error: { code: "57014", message: "timeout" } } }, {}, null],
    ["its own number is on a new account", { own, request: notRequested, stored: account("hone") }, {}, "Glow Studio"],
    ["a new studio whose number waits", { own: none, request: notRequested, stored: account("hone") }, {}, "Glow Studio"],
    ["a new studio without a number", { own: none, request: notRequested }, { HONE_SMS_STUDIO_ALLOWLIST: OTHER }, "Glow Studio"],
  ])("the name on pages a text links to: %s", async (_name, answers, env, name) => {
    const db = admin(answers);
    expect(await studioTextingName(db, { id: STUDIO, name: "Glow Studio" }, { ...ENV, ...env })).toBe(name);
    expect(await studioTextingName(db, null, { ...ENV, ...env })).toBeNull();
  });
  it("today's words come with today's links, the new words with the texting terms", () => {
    const links = (text: SmsConsentText) => [...renderToStaticMarkup(createElement(AppointmentSmsConsent, { text, checked: false })).matchAll(/href="([^"]+)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(links(heldConsentText("Glow Studio"))).toEqual([["/privacy#appointment-text-messages", "Privacy Policy"], ["/terms#appointment-text-messages", "Terms"]]);
    expect(links(appointmentSmsConsentText("Glow Studio"))).toEqual([["/privacy#appointment-text-messages", "Privacy Policy"], ["/sms-terms", "Text messaging terms"]]);
  });
  it("the held words are production's words before this release", () => {
    expect(heldConsentText("Glow Studio")).toMatchObject({
      version: "appointment_sms_consent_v2",
      label: "Text me appointment confirmations and reminders from Hone on behalf of Glow Studio.",
      lines: [
        "Appointment confirmations and reminders only. Messages: usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again.",
        "Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
        "Consent isn't a condition of booking. Email will still be used for appointment messages.",
      ],
    });
    expect(heldConsentText("  ").label).toContain("on behalf of your clinic.");
  });
  it("the server saves the words the page sent, whatever the rule is by then", () => {
    for (const text of [heldConsentText("Glow Studio"), appointmentSmsConsentText("Glow Studio")]) expect(smsConsentTextSeen(smsConsentShown(text), "Glow Studio")).toEqual(text);
  });
  it.each<[string, unknown]>([
    ["the studio was renamed after the page opened", smsConsentShown(heldConsentText("Glow Studio Two"))],
    ["only a version, with no sentence", "appointment_sms_consent_v2"],
    ["an older version", `appointment_sms_consent_v1 ${heldConsentText("Glow Studio").label}`],
    ["nothing", null],
    ["an empty answer", ""],
  ])("the server saves nothing when %s", (_name, shown) => {
    expect(smsConsentTextSeen(shown, "Glow Studio")).toBeNull();
  });
});

describe("what the pages say", () => {
  it("names the day in words, and promises no day while none is set", () => {
    const [dated, undated] = [ENV, { ...ENV, HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: undefined }].map((env) =>
      [sharedNumberStopException(env), sharedNumberStartException(env)].join(" "));
    expect(dated).toContain("Hone's shared number is an exception until January 24, 2027.");
    expect(dated).toContain("A START never undoes a STOP that was sent to this number before January 24, 2027.");
    expect(undated).toContain("Hone's shared number is an exception for now.");
    for (const page of [dated, undated]) expect(page).toContain("START cannot undo it, and neither can agreeing to texts again: that person gets email instead, if the studio has an email address for them.");
    expect(undated).not.toMatch(/\d|until|before/);
  });
  it("a client who agrees while START can't help is never told to reply START", () => {
    const done = (startHelps: boolean) => renderToStaticMarkup(createElement(TextConsentDone, { studioName: "Glow Studio", startHelps, startNumber: null }));
    expect(done(false)).not.toContain("START");
    expect(done(true)).toContain("reply START to");
  });
});
