import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPOINTMENT_SMS_HELP_REPLY,
  OLDER_ACCOUNT_HELP_REPLY,
  APPOINTMENT_SMS_SUPPORT_EMAIL,
  appointmentSmsHelpReply,
  FREE_TEXT_STOP_EMAIL_REPLY,
  FREE_TEXT_STOP_REPLY,
  freeTextStopReply,
  PUBLIC_SMS_CLAUSE_BREAKS,
  PUBLIC_SMS_HELP_LINE,
  PUBLIC_SMS_OPT_OUT_LINES,
  PUBLIC_SMS_OPT_OUT_REPLY_LINES,
  PUBLIC_SMS_OPT_OUT_WORDS,
  PUBLIC_SMS_PLAIN_OPT_OUTS,
  PUBLIC_SMS_START_LINES,
  PUBLIC_SMS_START_WORDS,
  PUBLIC_SMS_SHARED_NUMBER_LINE,
  PUBLIC_SMS_STOP_SCOPE,
  PUBLIC_SMS_STOP_SUMMARY,
  START_RESUMED_REPLY,
  START_STILL_BLOCKED_REPLY,
  SHARED_NUMBER_OPT_OUT_LINE,
} from "@/lib/sms/appointment-sms-copy";
import {
  FREE_TEXT_CLAUSE_BREAKS,
  FREE_TEXT_STOP_PHRASES,
  SMS_HELP_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  SMS_START_KEYWORDS,
} from "@/lib/sms/keywords";
import { isFreeTextOptOut } from "@/lib/sms/plain-stop";
import { isHelpKeyword, isOptOutKeyword, isStartKeyword, isStopKeyword } from "@/lib/sms/twilio";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const flat = (p: string) =>
  read(p)
    .replace(/&rsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/\{" "\}/g, " ")
    .replace(/<\/?strong>/g, "")
    .replace(/\s+/g, " ");
const PAGES = ["app/privacy/page.tsx", "app/terms/page.tsx", "app/sms-terms/page.tsx", "app/sms-consent/page.tsx"];
describe("the listed words are exactly the words the inbound route acts on", () => {
  it("every listed opt-out word opts out, and is printed", () => {
    for (const w of SMS_OPT_OUT_KEYWORDS) {
      expect(isOptOutKeyword(w), w).toBe(true);
      expect(PUBLIC_SMS_OPT_OUT_WORDS).toContain(w);
    }
  });
  it("every listed plain request opts out, and is printed", () => {
    for (const p of FREE_TEXT_STOP_PHRASES) {
      expect(isFreeTextOptOut(p), p).toBe(true);
      expect(PUBLIC_SMS_PLAIN_OPT_OUTS).toContain(`"${p}"`);
    }
  });
  it("a carrier's own confirmation is never presented as texts being back on, and nothing describes the old way of saving replies", () => {
    expect(PUBLIC_SMS_START_LINES.join(" ")).toContain("That confirmation alone does not mean texts are back on.");
    expect(PUBLIC_SMS_START_LINES.join(" ")).not.toContain("Before Hone saves replies separately");
  });
  it("START / UNSTOP and HELP / INFO match and are printed; YES is not a START", () => {
    for (const w of SMS_START_KEYWORDS) {
      expect(isStartKeyword(w), w).toBe(true);
      expect(PUBLIC_SMS_START_WORDS).toContain(w);
    }
    for (const w of SMS_HELP_KEYWORDS) {
      expect(isHelpKeyword(w), w).toBe(true);
      expect(PUBLIC_SMS_HELP_LINE).toContain(w);
    }
    expect(isStartKeyword("YES")).toBe(false);
    expect(PUBLIC_SMS_START_LINES.join(" ")).toContain("Replying YES does not turn texts back on.");
  });
  it("the printed matching rules hold: an extra word is not a keyword, a trailing mark or capital letters are", () => {
    expect(isOptOutKeyword("STOP NOW")).toBe(false);
    expect(PUBLIC_SMS_OPT_OUT_LINES[0]).toContain("Send just that word;");
    expect(isOptOutKeyword("stop!")).toBe(true);
    expect(isFreeTextOptOut("Stop texting me, thanks")).toBe(true);
    expect(isFreeTextOptOut("stop by the front desk")).toBe(false);
  });
});
describe("where a plain request's first clause ends: the printed list is the splitter's list", () => {
  it("every printed break ends the clause, and the page names exactly those breaks", () => {
    expect(PUBLIC_SMS_CLAUSE_BREAKS).toBe("full stop, exclamation mark, question mark, comma, semicolon or line break");
    expect(PUBLIC_SMS_OPT_OUT_LINES.join(" ")).toContain(`the part before its first ${PUBLIC_SMS_CLAUSE_BREAKS}:`);
    for (const b of FREE_TEXT_CLAUSE_BREAKS) {
      expect(isFreeTextOptOut(`stop texting me${b.char} thanks for everything`), b.name).toBe(true);
    }
  });
  it("the page does not present its list as the only requests that count, and says an opt-out word is surest", () => {
    for (const unlisted of ["stop texting me - thanks", "please stop texting me", "STOP NOW", "remove me from your list"]) {
      expect(FREE_TEXT_STOP_PHRASES).not.toContain(unlisted.toLowerCase());
      expect(isStopKeyword(unlisted), unlisted).toBe(true);
    }
    expect(isStopKeyword("no thanks, not for me")).toBe(false);
    expect(PUBLIC_SMS_OPT_OUT_LINES[1]).toBe(
      "A plain request to stop texts also counts as an opt-out when Hone recognizes it. Hone does not recognize every wording, so an opt-out word is the surest way.",
    );
    expect(PUBLIC_SMS_OPT_OUT_LINES[2]).toMatch(/^These plain requests always count when they are the whole message, or the part before its first /);
  });
  it("no page says that a dash or a colon ends the clause", () => {
    const printed = PUBLIC_SMS_OPT_OUT_LINES.join(" ");
    expect(printed).not.toMatch(/punctuation mark or line break/);
    expect(printed).not.toMatch(/\b(dash|hyphen|colon)\b/);
  });
});
describe("the printed replies are the replies the route sends", () => {
  it("the public lines quote the reply constants", () => {
    const optOut = PUBLIC_SMS_OPT_OUT_REPLY_LINES.join(" ");
    expect(optOut).toContain(`"${freeTextStopReply("[studio number]")}"`);
    expect(optOut).toContain(`If a later START could not lift that opt-out, the reply to the plain request is instead: "${FREE_TEXT_STOP_EMAIL_REPLY}"`);
    expect(optOut).toContain("no reply of its own is sent from the studio's number");
    const start = PUBLIC_SMS_START_LINES.join(" ");
    expect(start).toContain(`"${START_RESUMED_REPLY}"`);
    expect(start).toContain(`"${START_STILL_BLOCKED_REPLY}"`);
  });
  it("the HELP line promises only what every number's reply has: how to opt out and where to get help", () => {
    const replies = [
      appointmentSmsHelpReply({ studioName: "Glow Studio", contact: "hello@glow.example" }),
      appointmentSmsHelpReply({ studioName: "Glow Studio", contact: null }),
      APPOINTMENT_SMS_HELP_REPLY,
      OLDER_ACCOUNT_HELP_REPLY,
    ];
    for (const reply of replies) expect(reply).toMatch(/Reply STOP to opt out\. Help: \S+@\S+/);
    expect(PUBLIC_SMS_HELP_LINE).toContain("The reply says how to opt out and where to get help. From a studio's own number it may name the studio and its contact.");
    expect(PUBLIC_SMS_HELP_LINE).toContain("Our provider, Twilio, may send its own standard reply instead.");
    expect(PUBLIC_SMS_HELP_LINE).toContain(APPOINTMENT_SMS_SUPPORT_EMAIL);
    expect(APPOINTMENT_SMS_HELP_REPLY).toContain(APPOINTMENT_SMS_SUPPORT_EMAIL);
  });
  it("the route sends those same constants, imported, never a literal of its own", () => {
    const route = read("app/api/twilio/inbound-sms/route.ts");
    for (const name of [
      "appointmentSmsHelpReply",
      "freeTextStopReply",
      "FREE_TEXT_STOP_EMAIL_REPLY",
      "START_RESUMED_REPLY",
      "START_STILL_BLOCKED_REPLY",
    ]) {
      expect(route, name).toMatch(new RegExp(`\\b${name}\\b`));
    }
    for (const reply of [FREE_TEXT_STOP_REPLY, START_RESUMED_REPLY, START_STILL_BLOCKED_REPLY]) expect(route).not.toContain(reply);
    expect(read("lib/sms/twilio.ts")).toMatch(/from "\.\/keywords"/);
  });
});
describe("each public page prints the constants and none of the stale claims", () => {
  it("/sms-terms and /sms-consent print every opt-out, reply and START line", () => {
    for (const f of ["app/sms-terms/page.tsx", "app/sms-consent/page.tsx"]) {
      const src = read(f);
      expect(src, f).toMatch(/PUBLIC_SMS_OPT_OUT_LINES,\s+SHARED_NUMBER_OPT_OUT_LINE/);
      for (const c of ["PUBLIC_SMS_OPT_OUT_LINES", "PUBLIC_SMS_OPT_OUT_REPLY_LINES", "PUBLIC_SMS_START_LINES"]) expect(src, `${f} ${c}`).toContain(c);
    }
    expect(read("app/sms-terms/page.tsx")).toContain("{PUBLIC_SMS_HELP_LINE}");
    expect(read("app/sms-consent/page.tsx")).toContain("{OLDER_ACCOUNT_HELP_REPLY}");
    expect(read("app/sms-consent/page.tsx")).toContain("{appointmentSmsHelpReply(");
    expect(read("app/sms-consent/page.tsx")).toContain("{PUBLIC_SMS_STOP_SCOPE}");
  });
  it("/privacy and /terms say what a STOP to a shared number does, and leave the rest to the SMS Terms", () => {
    expect(flat("app/privacy/page.tsx")).toContain("A STOP to a number that several studios use stops the texts of every studio on it.");
    expect(flat("app/terms/page.tsx")).toContain("A STOP to that number can also stop the texts of the other studios on it, as the");
    for (const f of ["app/privacy/page.tsx", "app/terms/page.tsx"]) expect(read(f), f).not.toMatch(/PUBLIC_SMS_STOP_(SCOPE|SUMMARY)/);
    expect(PUBLIC_SMS_STOP_SUMMARY).toContain(PUBLIC_SMS_STOP_SCOPE);
    expect(PUBLIC_SMS_OPT_OUT_LINES.join(" ")).toContain(PUBLIC_SMS_STOP_SCOPE);
  });
  it("the stale sentences are gone from every page", () => {
    for (const f of PAGES) {
      const t = flat(f);
      expect(t, f).not.toContain("at that time, across studios");
      expect(t, f).not.toContain("Hone does not send its own");
      expect(t, f).not.toContain("After STOP, no further texts are sent to that number");
      expect(t, f).not.toMatch(/STOP \(or STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT\)/);
    }
  });
});
describe("per-studio senders: the wording describes the scope the code enforces (STOP and START per number, owner decision, 11 Dec 2026)", () => {
  it("the scope sentence: a STOP stops that number's texts, waitlist included; START to the same number restores that number only", () => {
    expect(PUBLIC_SMS_STOP_SCOPE).toBe(
      "This stops texts to that phone from the number it was sent to, appointment and waitlist texts alike, including any reminder " +
        "already queued. Other numbers can still text you unless an exception below applies. A START sent to the same number can lift that STOP only. If we cannot " +
        "tell which number a STOP went to, it stops texts from every number and START cannot undo it.",
    );
    expect(PUBLIC_SMS_STOP_SCOPE).not.toContain("every studio that uses Hone");
    expect(PUBLIC_SMS_STOP_SCOPE).not.toContain("shared number");
    const start = PUBLIC_SMS_START_LINES.join(" ");
    expect(start).toContain("to the same studio number to ask for texts from it to resume.");
    expect(start).toContain("It turns back on only texts from that number that you had already agreed to, appointment and waitlist texts alike, except that studio's waitlist texts if you chose email only for its waitlist.");
    expect(start).not.toContain("does not turn waitlist texts back on");
    expect(start).not.toContain("shared number");
    expect(start).toContain(`Appointment texts: "${START_RESUMED_REPLY}"`);
    expect(start).toContain('The studio\'s waitlist texts: "Texts from [studio] are back on for its waitlist."');
    expect(start).toContain('Both: "Texts from [studio] are back on, for appointments and its waitlist."');
    expect(start).toContain(`it replies: "${START_STILL_BLOCKED_REPLY}"`);
    expect(start).toContain("if we cannot check, no reply is sent.");
    const t = flat("app/privacy/page.tsx");
    expect(t).toContain("Reply STOP at any time to opt out. A STOP to a number that several studios use stops the texts of every studio on it. The");
    expect(t).toContain("say which texts a STOP stops and what START does. Email may still be used for appointment messages. See section 9 for what we keep so that we can honour it.");
  });
  it("the sends resolve the studio's own approved sender (the wording above is written for that)", () => {
    for (const f of ["lib/sms/send-appointment.ts", "lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      expect(read(f), f).toMatch(/\bresolveSenderWithinLimits\(/);
    }
    expect(read("lib/sms/texting-limits.ts")).toMatch(/\bresolveStudioSmsSender\(/);
    expect(read("app/api/cron/appointment-reminders/route.ts")).toContain('from "@/lib/sms/send-appointment"');
  });
  it("HON-93: the public pages say texts may come from Hone's shared notification number, which names the studio, and how STOP, START and HELP work on it", () => {
    expect(PUBLIC_SMS_SHARED_NUMBER_LINE).toBe(
      "Some Canadian studios text from a shared notification number that Hone operates. Each text from it names the studio it is from. " +
        "It texts Canadian mobile numbers only; other clients get email, if the studio has an address for them. HELP to it is answered with Hone's support address.",
    );
    const terms = flat("app/sms-terms/page.tsx");
    expect(terms).toContain("...PUBLIC_SMS_START_LINES, `${PUBLIC_SMS_SHARED_NUMBER_LINE} ${sharedNumberStartException()}`, ]");
    expect(terms).toContain("or, for some studios in Canada, from a shared notification number that Hone operates. A studio with neither sends no texts.");
    expect(terms).toContain("from the studio's own approved number or from Hone's shared notification number, to a person who opted in");
    expect(terms).not.toContain("A studio without an approved number sends no texts.");
    expect(flat("app/sms-consent/page.tsx")).toContain("Each studio is the sender of its own texts and is named in each one. They leave from that studio's own approved number, or from Hone's shared notification number for some studios in Canada.");
    expect(flat("app/terms/page.tsx")).toContain("studio's own approved number, or from Hone's shared notification number for some studios in Canada; each text names the studio.");
  });
  it("/sms-terms and /privacy name the studio as the sender, and only the shared number's texts are said to be sent by Hone on the studio's behalf", () => {
    expect(flat("app/sms-terms/page.tsx")).toContain("are text messages that a studio sends, using Hone, from the studio's own approved number or from Hone's shared notification number");
    expect(flat("app/privacy/page.tsx")).toContain("the studio may send you text messages, using Hone");
    for (const f of PAGES) {
      const t = flat(f);
      expect(t, f).not.toMatch(/Hone sends (you )?text messages on behalf|from a Hone phone number|a single Hone platform number|texts on that studio's behalf/);
    }
  });
  it("/privacy says what a waitlist choice keeps, for how long, and when a code is sent (0428; only START lifts a STOP, and Verify never codes a phone that ever sent STOP: Option A)", () => {
    const t = flat("app/privacy/page.tsx");
    for (const s of [
      "Choosing texts or email for a waitlist. The waitlist emails of some studios may include a link to choose how that studio reaches you about its waitlist: by text, or by email only.",
      "To choose texts, you enter a code we text to the number on your waitlist entry.",
      "We send a code only when you ask for one on that page, and never to a phone that has ever replied STOP, even after a START. Text START to the studio's own number to request texts again. Another STOP may still apply. A code never lifts a STOP. Email only is always available.",
      "If you choose email only, that studio sends its waitlist messages, including any offer of an appointment, by email and not by text.",
      "a keyed fingerprint of your number (never the number itself), the exact wording shown, the time, and the studio.",
      "We keep these records for as long as we keep your waitlist entry.",
      "They never change an opt-out or appointment texts.",
    ]) {
      expect(t).toContain(s);
    }
    expect(t).not.toContain("contact the studio to ask for texts");
    expect(t).not.toContain("you first text START to the studio's number, then enter a code");
    expect(t).not.toContain("Turning waitlist texts back on");
    expect(t).not.toMatch(/\d+-digit code/);
  });
  it("4a, wording A and 4b are on /privacy, rewritten for studio numbers", () => {
    const t = flat("app/privacy/page.tsx");
    for (const s of [
      'Text-message opt-outs. When you reply STOP to a text from a studio that uses Hone, or send a clear request such as "stop texting me", we keep a short record so that we keep honouring it',
      "the number you replied to (when we can tell which)",
      "because it is what stops texts to you again, including if your number is later added to a new client or waitlist record. The SMS Terms say which texts a STOP stops.",
      "Where START works, it lifts the STOP you sent to that same number, for texts you have already agreed to receive, appointment and waitlist texts alike; it does not delete the record, and it does not give consent you did not give.",
      "we never send a verification code by text to a phone that has ever replied STOP, even after a START; you can use email instead.",
      "We keep this record for as long as Hone sends text messages and do not set a fixed deletion date.",
      "Text-message consent. If you agree to appointment texts on a booking form, or on a consent page the studio sent you by email, we keep a record of your agreement for that studio",
      "If you tick the text-message box on a studio's booking form, or on a consent page the studio sent you by email,",
      "Appointment texts go to clients who agreed on that studio's booking form, or on a consent page the studio sent them by email;",
      "reply HELP for how to opt out and where to get help, or email Hone support at support@hone.care.",
      "for its waitlist; see Choosing texts or email for a waitlist below.",
      "To choose texts, you enter a code we text to the number on your waitlist entry.",
      "A log entry for each STOP we act on is kept in the studio's activity log, showing the time.",
    ]) {
      expect(t).toContain(s);
    }
    expect(t).not.toContain("SHARED-SENDER DEPENDENCY");
  });
  it("/privacy says which number a studio texts from, in both countries, and no page says a US studio can use the shared number", () => {
    const t = flat("app/privacy/page.tsx");
    expect(t).toContain(
      "Where text messages are available for a studio, Hone may switch on confirmations and reminders for it, and its owner decides which of them stay on. It texts from a number of its own, which Hone operates for it, or, for some studios in Canada, from Hone's shared number; Hone sends those shared-number texts on the studio's behalf. Hone's software handles your reply. A studio with no number to text from reaches you by email.",
    );
    expect(t).not.toContain("its texts leave from the studio's own approved number");
    for (const f of PAGES) expect(flat(f), f).not.toContain("a studio without one");
  });
  it("the shared number honours plain requests without sending its own confirmation", () => {
    expect(SHARED_NUMBER_OPT_OUT_LINE).toContain("Hone's shared number honours the same opt-out words and plain requests");
    expect(SHARED_NUMBER_OPT_OUT_LINE).toContain("Hone sends no confirmation from the shared number");
    expect(flat("app/privacy/page.tsx")).toMatch(/such as "stop texting me"[^{]*\{SHARED_NUMBER_OPT_OUT_LINE\}/);
  });
  it("Twilio alone is named for a toll-free number's verification, with retention criteria and its policy linked, and no period", () => {
    const t = flat("app/privacy/page.tsx");
    expect(t).toContain("Twilio (SMS delivery, where a studio uses text messages, and verification of a toll-free number, where a studio gets one of its own)");
    expect(t).toContain(
      "Twilio keeps the verification details of a studio's toll-free number, such as the studio's business details and sample messages, under its own privacy policy, and Hone cannot promise to delete them there.",
    );
    expect(t).toContain('href="https://www.twilio.com/en-us/legal/privacy"');
    for (const f of PAGES) expect(read(f), f).not.toMatch(/campaign ?registry/i);
    const at = t.indexOf("Twilio keeps the verification details");
    const para = t.slice(at, at + 600);
    expect(para).not.toMatch(/\b\d+\s*(day|month|year)s?\b/i);
  });
  it("removal requests: wording B (the owner's choice) and the minimum-data sentence, never option C", () => {
    const t = flat("app/privacy/page.tsx");
    expect(t).toContain(
      "Because this record is what keeps us from texting you again, we keep it even when you ask us to delete your information. You can still email privacy@hone.care with questions about it. We keep only what we need to honour your opt-out.",
    );
    expect(t).not.toContain("If you want this record deleted");
  });
  it("the activity-log sentence no longer mentions any part of the number (the STOP audit row keeps none)", () => {
    expect(flat("app/privacy/page.tsx")).not.toContain("partly hidden form of your number");
  });
  it("no page claims a fixed SMS retention period, an automatic purge or automatic deletion", () => {
    for (const f of PAGES) {
      const t = flat(f);
      expect(t, f).not.toMatch(/years after your last (STOP|START)/i);
      expect(t, f).not.toMatch(/automatically (delete|erase|purge)/i);
    }
  });
});
