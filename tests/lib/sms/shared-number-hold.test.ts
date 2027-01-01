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
import { decideStart, decideStop, parseSmsPermissionFacts, sharedNumberReach, smsSendVerdict, type SenderKeywordFacts, type SmsPermissionFacts } from "@/lib/sms/consent-ledger";
import { noteProviderOptOut, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
import {
  HELD_WAITLIST_SMS_NOTICE_LINES,
  heldConsentText,
  sharedNumberStartException,
  sharedNumberStopException,
  smsConsentTextSeen,
  smsWordingShown,
  sharedNumberStaysSilent,
  stopSender,
  studioTextingName,
} from "@/lib/sms/shared-number-hold";
import { sharedNumberHoldDay, sharedNumberHoldOn } from "@/lib/sms/shared-number-day";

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

describe("which number a STOP is written for", () => {
  it("the number it was sent to, before the day and after it", () => {
    for (const to of [SHARED, A]) for (const now of [BEFORE, FROM_THE_DAY]) expect(stopSender(to, ENV, now)).toBe(to);
  });
  it.each([undefined, "", "not a number"])("with no usable shared number set (%s), every number may be it: no number, so it blocks all", (from) => {
    expect(stopSender(A, { ...ENV, TWILIO_FROM_NUMBER: from }, BEFORE)).toBeNull();
  });
  it("an unusable number the message came to is treated the same way", () => {
    expect(stopSender("", ENV, BEFORE)).toBeNull();
  });
  it("only the shared number stays silent, and only before the day", () => {
    expect([SHARED, A].map((to) => sharedNumberStaysSilent(to, ENV, BEFORE))).toEqual([true, false]);
    expect(sharedNumberStaysSilent(SHARED, ENV, FROM_THE_DAY)).toBe(false);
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
const facts = (keywords: readonly SenderKeywordFacts[]): SmsPermissionFacts => ({ phone: CLIENT, purposes: ["appointment_reminders"], unwordedConsent: false, keywords });
function ledgerAfter(messages: Message[], dayPassesAt: number, env: Record<string, string | undefined>): SenderKeywordFacts[] {
  const ledger = new Map<string | null, SenderKeywordFacts>();
  messages.forEach((m, i) => {
    const at = new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString();
    const now = i < dayPassesAt ? BEFORE : FROM_THE_DAY;
    const input = { messageSid: null, senderPhone: CLIENT, studioNumber: m.to, recordedMessageSids: new Set<string>() };
    if (m.kind === "stop") {
      if (decideStop(input).outcome !== "recorded") throw new Error("a STOP was not recorded");
      const sender = stopSender(m.to, env, now);
      return void ledger.set(sender, { sender, lastStopAt: at, lastStartAt: ledger.get(sender)?.lastStartAt ?? null });
    }
    if (decideStart({ ...input, agreedPurposes: ["appointment_reminders"], keywords: [...ledger.values()] }).outcome !== "restored") return;
    ledger.set(m.to, { sender: m.to, lastStopAt: ledger.get(m.to)!.lastStopAt, lastStartAt: at });
  });
  return [...ledger.values()];
}
const mayText = (keywords: readonly SenderKeywordFacts[], sender: string, now = FROM_THE_DAY) =>
  smsSendVerdict(facts(keywords), { purpose: "appointment_reminders", sender }, sharedNumberReach(ENV, now)).ok;

describe("before the day, START works and a STOP reaches as far as it does today", () => {
  const can = (messages: Message[]) => {
    const ledger = ledgerAfter(messages, messages.length, ENV);
    return Object.fromEntries([["shared", SHARED], ["a", A], ["b", B]].map(([name, sender]) => [name, mayText(ledger, sender!, BEFORE)]));
  };
  const stop = (to: string | null): Message => ({ kind: "stop", to });
  const start = (to: string | null): Message => ({ kind: "start", to });
  const [ALL, NONE] = [{ shared: true, a: true, b: true }, { shared: false, a: false, b: false }];
  it.each<[string, Message[], Record<string, boolean>]>([
    ["a STOP to the shared number stops every number", [stop(SHARED)], NONE],
    ["START on the shared number clears the only STOP", [stop(SHARED), start(SHARED)], ALL],
    ["so does one START after two STOPs", [stop(SHARED), stop(SHARED), start(SHARED)], ALL],
    ["START to another number does not", [stop(SHARED), start(A)], NONE],
    ["a STOP to a studio's own number also stops the shared one, and no other studio's", [stop(A)], { shared: false, a: false, b: true }],
    ["START on the studio number clears its one STOP for both", [stop(A), start(A)], ALL],
    ["START to the shared number does not", [stop(A), start(SHARED)], { shared: false, a: false, b: true }],
    ["a STOP that names no number stops all, and no START helps", [stop(null), start(SHARED), start(A)], NONE],
    ["START without a STOP changes nothing", [start(SHARED)], ALL],
  ])("%s", (_name, messages, expected) => {
    expect(can(messages)).toEqual(expected);
  });
  it.each([
    [SHARED, A, SHARED, A], [SHARED, A, A, SHARED],
    [A, SHARED, SHARED, A], [A, SHARED, A, SHARED],
  ])("after independent STOPs to %s then %s, START to %s leaves %s stopped", (first, second, restart, other) => {
    const once = [stop(first), stop(second), start(restart)];
    expect(can(once)).toEqual({ shared: false, a: false, b: restart === SHARED });
    expect(can([...once, start(other)])).toEqual(ALL);
    const ledger = ledgerAfter(once, once.length, ENV);
    expect(mayText(ledger, restart, FROM_THE_DAY)).toBe(true);
    expect(mayText(ledger, other, FROM_THE_DAY)).toBe(false);
  });
  it("in every order of up to four messages it is never looser than the lasting rule", () => {
    const all = sequences(4);
    let stricter = 0;
    for (const messages of all) {
      const ledger = ledgerAfter(messages, messages.length, ENV);
      for (const sender of [SHARED, A, B]) {
        const [now, lasting] = [mayText(ledger, sender, BEFORE), mayText(ledger, sender)];
        if (now && !lasting) throw new Error(`texts from ${sender} only before the day: ${JSON.stringify(messages)}`);
        if (!now && lasting) stricter += 1;
      }
    }
    expect(all).toHaveLength(1 + 7 + 7 ** 2 + 7 ** 3 + 7 ** 4);
    expect(stricter).toBeGreaterThan(0);
  });
  const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 0, minute)).toISOString();
  const restored = { sender: SHARED, last_stop_at: at(1), last_start_at: at(5), stop_stands: false };
  const copied = { sender: A, last_stop_at: at(1), last_start_at: null, stop_stands: true, standing_stops_copied_from: SHARED };
  const parse = (...keywords: unknown[]) => parseSmsPermissionFacts({
    phone: CLIENT, purposes: ["appointment_reminders"], unworded_consent: false, keywords,
  });
  it("a STOP copied to a studio's new number does not keep the shared one stopped after START", () => {
    const ledger = parse(restored, copied)!.keywords;
    expect([SHARED, A].map((sender) => mayText(ledger, sender, BEFORE))).toEqual([true, false]);
  });
  it.each([undefined, null, B])("matching timestamps cannot prove a copy with provenance %s", (source) => {
    const ledger = parse(restored, { ...copied, standing_stops_copied_from: source })!.keywords;
    expect(mayText(ledger, SHARED, BEFORE)).toBe(false);
  });
  it("does not mistake independent STOPs within the same millisecond for a copy", () => {
    for (const time of ["2026-10-01T10:00:00.000001Z", "2026-10-01T10:00:00.000002Z"]) {
      const ledger = [
        { sender: SHARED, lastStopAt: "2026-10-01T10:00:00.000001Z", lastStartAt: "2026-10-01T10:05:00Z" },
        { sender: A, lastStopAt: time, lastStartAt: null, stopStands: true },
      ];
      expect(mayText(ledger, SHARED, BEFORE)).toBe(false);
    }
  });
  it("rejects malformed copy evidence", () => {
    expect(parse(restored, { ...copied, standing_stops_copied_from: "true" })).toBeNull();
  });
  it("a copied STOP still needs a later START on the shared number and cannot cancel other STOPs", () => {
    for (const keywords of [
      [copied],
      [copied, { ...restored, last_stop_at: null }],
      [copied, { ...restored, last_start_at: at(1) }],
      [copied, { ...restored, last_start_at: null }],
      [copied, restored, { ...copied, sender: B, standing_stops_copied_from: null }],
    ]) expect(mayText(parse(...keywords)!.keywords, SHARED, BEFORE)).toBe(false);
  });
  it("while nobody knows which number is shared, any STOP that stands blocks every number", () => {
    const reach = sharedNumberReach({ ...ENV, TWILIO_FROM_NUMBER: "" }, BEFORE);
    expect([SHARED, A, B].map((sender) => smsSendVerdict(facts(ledgerAfter([stop(A)], 1, ENV)), { purpose: "appointment_reminders", sender }, reach).ok)).toEqual([false, false, false]);
  });
  it("from the day on, a STOP and a START to the shared number act on that number only", () => {
    expect([SHARED, A, B].map((s) => mayText(ledgerAfter([stop(SHARED)], 0, ENV), s))).toEqual([false, true, true]);
    expect([SHARED, A, B].map((s) => mayText(ledgerAfter([stop(SHARED), start(SHARED)], 0, ENV), s))).toEqual([true, true, true]);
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
  it.each([["own", A], ["shared", SHARED]])("%s number: one write, for that number, under the message's id", async (_name, to) => {
    const { db, calls } = admin([]);
    expect(await stop(db, to)).toBe("recorded");
    expect(calls.map((c) => [c.sender, c.sid])).toEqual([[to, "SM1"]]);
  });
  it("a failed write is an error, so the rows are held and Twilio sends it again", async () => {
    expect(await stop(admin([{ data: null, error: { code: "08006" } }]).db, SHARED)).toBe("error");
  });
  const standing = [{ sender: SHARED, last_stop_at: "2027-01-01T00:00:00Z", last_start_at: null }];
  it.each<[string, string, unknown[], Array<string | null>]>([
    ["on a studio's own number: that number", A, [], [A]],
    ["on the shared number, never seen by Hone: no number, so no START lifts it", SHARED, [], [null]],
    ["on the shared number, with the client's STOP recorded: that STOP", SHARED, standing, [SHARED]],
  ])("an opt-out Twilio reports on a send (21610) %s", async (_name, to, keywords, expected) => {
    const facts = { data: { phone: CLIENT, purposes: [], unworded_consent: false, keywords }, error: null };
    const { db, calls } = admin(to === SHARED ? [facts] : []);
    await noteProviderOptOut(db, CLIENT, { ok: false, providerErrorCode: 21610 }, to);
    expect(calls.filter((c) => c.fn === "record_sms_provider_stop").map((c) => c.sender)).toEqual(expected);
  });
});

describe("which words a client sees", () => {
  const STUDIO = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const own = { data: [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: A }], error: null };
  const none = { data: [], error: null };
  const rule = (state: string, by_itself = true) => ({ data: [{ state, by_itself }], error: null });
  const off = rule("off", false);
  const missing = (fn: string) => ({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}(p_studio_id) in the schema cache`, hint: null } });
  const account = (owner: string | null) => ({ data: [{ studio_id: STUDIO, account_owner: owner, account_sid: owner === "hone" ? `AC${"5".repeat(32)}` : null, account_country: "CA", account_state: owner === "hone" ? "active" : null }], error: null });
  type Answers = { own: unknown; rule: unknown; stored?: unknown };
  const admin = (answers: Answers) =>
    ({ rpc: async (fn: string) => (fn === "resolve_approved_studio_sms_sender" ? answers.own : fn === "studio_sms_sender_account" ? answers.stored ?? none : answers.rule) }) as unknown as SupabaseClient;
  const shown = (answers: Answers, env: Record<string, string | undefined>, now = BEFORE) =>
    smsWordingShown(
      admin(answers), STUDIO, "Glow Studio", { ...ENV, ...env }, now,
    );
  const TODAY = { consent: heldConsentText("Glow Studio"), waitlistLines: HELD_WAITLIST_SMS_NOTICE_LINES };
  const NEW = { consent: appointmentSmsConsentText("Glow Studio"), waitlistLines: WAITLIST_SMS_NOTICE_LINES };
  const listed = { HONE_SMS_STUDIO_ALLOWLIST: STUDIO };
  // Older account: today's words, before the day and after it. New account: the new words.
  it.each<[string, Answers, Record<string, string | undefined>, "shared" | "older" | "new", boolean]>([
    ["listed for the shared number", { own: none, rule: off }, listed, "shared", true],
    ["texting by itself", { own: none, rule: rule("on") }, {}, "shared", true],
    ["its plan ran out", { own: none, rule: rule("no_plan") }, {}, "shared", false],
    ["paused by Hone", { own: none, rule: rule("paused") }, {}, "shared", false],
    ["listed, and the rule says no", { own: none, rule: rule("not_open", false) }, listed, "shared", true],
    ["its own approved number is on the older account", { own, rule: off, stored: account("legacy") }, {}, "older", true],
    ["listed, and its own approved number is on the older account", { own, rule: off, stored: account("legacy") }, listed, "older", true],
    ["its own number on the older account waits for approval", { own: none, rule: off, stored: account("legacy") }, {}, "older", false],
    ["its own approved number is on a new account", { own, rule: rule("own_number"), stored: account("hone") }, {}, "new", true],
    ["listed, and its own number on a new account is approved", { own, rule: off, stored: account("hone") }, listed, "new", true],
    ["listed, and its own number on a new account still waits", { own: none, rule: off, stored: account("hone") }, listed, "shared", true],
    ["a new studio whose number waits", { own: none, rule: rule("not_canadian", false), stored: account("hone") }, {}, "new", false],
    ["nobody recorded the number's account", { own, rule: off, stored: account(null) }, {}, "older", true],
    ["the number's account cannot be read", { own, rule: off, stored: { data: null, error: { code: "57014", message: "timeout" } } }, {}, "older", true],
    ["on neither", { own: none, rule: off }, { HONE_SMS_STUDIO_ALLOWLIST: OTHER }, "new", false],
    ["a malformed list", { own: none, rule: off }, { HONE_SMS_STUDIO_ALLOWLIST: "nope" }, "shared", true],
    ["an unreadable rule", { own: none, rule: { data: null, error: { code: "57014", message: "timeout" } } }, {}, "shared", true],
    ["the migrations not applied yet", { own: missing("resolve_approved_studio_sms_sender"), rule: missing("shared_texting_state") }, {}, "shared", false],
  ])("%s", async (_name, answers, env, on, offered) => {
    const words = on === "new" ? NEW : TODAY;
    expect(await shown(answers, env)).toEqual({ ...words, held: on === "shared", offered });
    expect(await shown(answers, env, FROM_THE_DAY)).toEqual({ ...words, held: false, offered });
  });
  // null: the pages a text links to stay the ones of production 0066ba594c (tests/app/older-account-pages.test.ts).
  it.each<[string, Answers, Record<string, string | undefined>, string | null]>([
    ["on the shared number", { own: none, rule: off }, listed, null],
    ["its own number is on the older account", { own, rule: off, stored: account("legacy") }, {}, null],
    ["nobody recorded the number's account", { own, rule: off, stored: account(null) }, {}, null],
    ["the number's account cannot be read", { own, rule: off, stored: { data: null, error: { code: "57014", message: "timeout" } } }, {}, null],
    ["its own number is on a new account", { own, rule: off, stored: account("hone") }, {}, "Glow Studio"],
    ["a new studio whose number waits", { own: none, rule: off, stored: account("hone") }, {}, "Glow Studio"],
    ["a new studio without a number", { own: none, rule: off }, { HONE_SMS_STUDIO_ALLOWLIST: OTHER }, "Glow Studio"],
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
    expect(undated).toContain("Hone's shared number is an exception for now.");
    for (const page of [dated, undated]) expect(page).toContain("A STOP from the time when START did not work there yet stays: START cannot undo it, and neither can agreeing to texts again: that person gets email instead, if the studio has an email address for them.");
    for (const page of [dated, undated]) {
      expect(page).toContain("If you sent STOP to both numbers, text START to each one");
      expect(page).toContain("A START only lifts a STOP sent to that same number.");
      expect(page).toContain("texts from the new number may stay off.");
      expect(page).not.toMatch(/undoes both|turns them back on/);
    }
    expect(undated).not.toMatch(/\d|until|before/);
  });
  it("a client who agrees while START can't help is never told to reply START", () => {
    const done = (startHelps: boolean) => renderToStaticMarkup(createElement(TextConsentDone, { studioName: "Glow Studio", startHelps, startNumber: null }));
    expect(done(false)).not.toContain("START");
    expect(done(true)).toContain("reply START to");
  });
});
