import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appointmentSmsHelpReply,
  FREE_TEXT_STOP_EMAIL_REPLY,
  FREE_TEXT_STOP_REPLY,
  PUBLIC_SMS_CLAUSE_BREAKS,
  PUBLIC_SMS_HELP_LINE,
  PUBLIC_SMS_OPT_OUT_LINES,
  PUBLIC_SMS_OPT_OUT_REPLY_LINES,
  PUBLIC_SMS_OPT_OUT_WORDS,
  PUBLIC_SMS_PLAIN_OPT_OUTS,
  PUBLIC_SMS_START_LINES,
  PUBLIC_SMS_START_WORDS,
  PUBLIC_SMS_STOP_SCOPE,
  PUBLIC_SMS_STOP_SUMMARY,
  START_RESUMED_REPLY,
  START_STILL_BLOCKED_REPLY,
} from "@/lib/sms/appointment-sms-copy";
import {
  FREE_TEXT_CLAUSE_BREAKS,
  FREE_TEXT_STOP_PHRASES,
  SMS_HELP_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  SMS_START_KEYWORDS,
} from "@/lib/sms/keywords";
import { isFreeTextOptOut, isHelpKeyword, isOptOutKeyword, isStartKeyword, isStopKeyword } from "@/lib/sms/twilio";

// HON-93: the public pages say ONLY what the inbound route does. The pages print constants built from the arrays the route matches on and
// the replies it sends; this file pins both directions so a word or a reply cannot drift between the code and the page.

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
    expect(isStopKeyword("STOP NOW")).toBe(false);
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
  it("a dash or a colon does not end the clause, and no page says it does", () => {
    for (const sep of [" - ", " \u2013 ", ": "]) {
      expect(isFreeTextOptOut(`stop texting me${sep}thanks`), JSON.stringify(sep)).toBe(false);
    }
    expect(isStopKeyword("stop texting me - thanks")).toBe(false);
    const printed = PUBLIC_SMS_OPT_OUT_LINES.join(" ");
    expect(printed).not.toMatch(/punctuation mark or line break/);
    expect(printed).not.toMatch(/\b(dash|hyphen|colon)\b/);
    expect(read("lib/sms/twilio.ts")).toContain("body.split(FREE_TEXT_CLAUSE_SPLIT, 1)");
  });
});

describe("the printed replies are the replies the route sends", () => {
  it("the public lines quote the reply constants", () => {
    const optOut = PUBLIC_SMS_OPT_OUT_REPLY_LINES.join(" ");
    expect(optOut).toContain(`"${FREE_TEXT_STOP_REPLY}"`);
    expect(optOut).toContain(`If a later START could not lift that opt-out, the reply to the plain request is instead: "${FREE_TEXT_STOP_EMAIL_REPLY}"`);
    expect(optOut).toContain("no reply of its own is sent from the studio's number");
    const start = PUBLIC_SMS_START_LINES.join(" ");
    expect(start).toContain(`"${START_RESUMED_REPLY}"`);
    expect(start).toContain(`"${START_STILL_BLOCKED_REPLY}"`);
    expect(PUBLIC_SMS_HELP_LINE).toContain(`"${appointmentSmsHelpReply({ studioName: "Glow Studio", contactEmail: "hello@glow.example" })}"`);
    expect(PUBLIC_SMS_HELP_LINE).toContain(`"${appointmentSmsHelpReply({ studioName: "Glow Studio", contactEmail: null })}"`);
    // HELP contact, option A (6 Dec 2026): a studio's address appears only once its owner has confirmed a texting contact; the public
    // copy says exactly that, never "published" (a published post-care address is never used).
    expect(PUBLIC_SMS_HELP_LINE).toContain("how to opt out and the studio's confirmed texting contact, for example");
    // 0429: the owner may confirm an email OR a phone number, so the line never says which.
    expect(PUBLIC_SMS_HELP_LINE).not.toContain("texting contact email");
    expect(PUBLIC_SMS_HELP_LINE).toContain("A studio that hasn't confirmed a texting contact points you to Hone's support address instead");
    expect(PUBLIC_SMS_HELP_LINE).not.toMatch(/published/);
  });
  it("the route sends those same constants, imported, never a literal of its own", () => {
    const route = read("app/api/twilio/inbound-sms/route.ts");
    for (const name of [
      "appointmentSmsHelpReply",
      "FREE_TEXT_STOP_REPLY",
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
      for (const c of ["PUBLIC_SMS_OPT_OUT_LINES", "PUBLIC_SMS_OPT_OUT_REPLY_LINES", "PUBLIC_SMS_START_LINES"]) expect(src, `${f} ${c}`).toContain(c);
    }
    expect(read("app/sms-terms/page.tsx")).toContain("{PUBLIC_SMS_HELP_LINE}");
    expect(read("app/sms-consent/page.tsx")).toContain("{PUBLIC_SMS_HELP_LINE}");
    expect(read("app/sms-consent/page.tsx")).toContain("{PUBLIC_SMS_STOP_SCOPE}");
  });
  it("/privacy prints the scope sentence and /terms the summary", () => {
    expect(read("app/privacy/page.tsx")).toContain("{PUBLIC_SMS_STOP_SCOPE}");
    expect(read("app/terms/page.tsx")).toContain("{PUBLIC_SMS_STOP_SUMMARY}");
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

describe("per-studio senders: the wording describes the scope the code enforces (Sam's decision 5, 6 Dec 2026)", () => {
  // The behaviours are pinned in tests/lib/sms/stop-scope-behaviours.test.ts: a STOP to a studio's number blocks that number's appointment
  // texts (1, 2); an unknown destination blocks every studio (3); ANY STOP blocks waitlist texts at every studio (4); START lifts only its
  // own number and never waitlist texts (1, 4). Every sentence below says exactly that, the waitlist part explicitly (BROADER THAN STUDIO).
  it("the scope sentence: per studio number for appointment texts, every studio for waitlist texts, every studio for an unknown number", () => {
    expect(PUBLIC_SMS_STOP_SCOPE).toBe(
      "This stops appointment texts from that studio's number to that phone, including for client records added later and any reminder " +
        "already queued; texts from other studios' numbers continue. It also stops waitlist texts to that phone from every studio that " +
        "uses Hone. If we cannot tell which number the STOP was sent to, it stops texts from every studio.",
    );
    expect(PUBLIC_SMS_STOP_SCOPE).not.toContain("shared number");
    const start = PUBLIC_SMS_START_LINES.join(" ");
    expect(start).toContain("to the same studio number");
    expect(start).toContain("It turns back on only appointment texts from that number that you had already agreed to");
    expect(start).toContain("it does not turn waitlist texts back on");
    expect(start).not.toContain("shared number");
    const t = flat("app/privacy/page.tsx");
    expect(t).toContain("Reply STOP at any time to opt out. {PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages. See section 9 for what we keep so that we can honour it.");
  });
  it("the sends resolve the studio's own approved sender (the wording above is written for that)", () => {
    for (const f of ["lib/sms/send-appointment.ts", "lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      expect(read(f), f).toMatch(/\bresolveStudioSmsSender\(/);
    }
    // the reminder cron sends through send-appointment, so it inherits that resolution
    expect(read("app/api/cron/appointment-reminders/route.ts")).toContain('from "@/lib/sms/send-appointment"');
  });
  it("/sms-terms and /privacy name the studio as the sender, and no page says Hone sends on a studio's behalf", () => {
    expect(flat("app/sms-terms/page.tsx")).toContain("are text messages that a studio sends, using Hone, from the studio's own approved number");
    expect(flat("app/privacy/page.tsx")).toContain("the studio you booked with sends you text messages, using Hone");
    for (const f of PAGES) {
      const t = flat(f);
      expect(t, f).not.toMatch(/Hone sends (you )?text messages on behalf|from a Hone phone number|a single Hone platform number|texts on that studio's behalf/);
    }
  });
  it("/privacy says what a waitlist re-consent keeps, for how long, and when a code is sent (0428, Privacy addendum F.2)", () => {
    const t = flat("app/privacy/page.tsx");
    for (const s of [
      "Turning waitlist texts back on. If a studio's waitlist email could not be texted to you because of an earlier opt-out, it may include a link to turn that studio's waitlist texts back on.",
      "We text a 6-digit code to the number on your waitlist entry only when you ask for one on that page.",
      "a keyed fingerprint of your number (never the number itself), the exact wording you agreed to, the time, and the studio.",
      "These records are deleted with your waitlist entry.",
      "Hone keeps the opt-out record itself, as described above;",
      "They turn texts back on only for that studio's waitlist, never for appointment texts.",
      "An opt-out sent to Hone's own number, or one a studio recorded for you, cannot be lifted this way.",
    ]) {
      expect(t).toContain(s);
    }
    expect(t).not.toContain("contact the studio to ask for texts");
  });
  it("4a, wording A and 4b are on /privacy, rewritten for studio numbers (PROPOSED for Privacy re-review)", () => {
    const t = flat("app/privacy/page.tsx");
    for (const s of [
      'Text-message opt-outs. When you reply STOP to a text from a studio that uses Hone, or send a clear request such as "stop texting me", we keep a short record so that we keep honouring it',
      "the studio number you replied to (when we can tell which)",
      "because it is what stops texts to you again: appointment texts from that studio's number, and waitlist texts from every studio, including if your number is later added to a new client or waitlist record.",
      "Replying START to the same studio number lifts the block for appointment texts from that number you have already agreed to receive; it does not turn waitlist texts back on, it does not delete the record, and it does not give consent you did not give.",
      "We keep this record for as long as Hone sends text messages and do not set a fixed deletion date.",
      "Text-message consent. If you agree to appointment texts on a booking form, or on a consent page the studio sent you by email, we keep a record of your agreement for that studio",
      // Privacy addendum C.1 items 1, 3 and 4
      "If you tick the text-message box when you book online, or on a consent page the studio sent you by email,",
      "Appointment texts go to clients who agreed on that studio's booking form, or on a consent page the studio sent them by email;",
      "reply HELP and the studio's number answers with the studio's name and where to get help, or email Hone support at support@hone.care.",
      // 0428 (Privacy addendum F.2): the email-only sentence now points to the re-consent link instead of "contact the studio".
      "you did not give. Waitlist invitations then come by email; see Turning waitlist texts back on below.",
      "showing the time and a partly hidden form of your number.",
    ]) {
      expect(t).toContain(s);
    }
    expect(t).not.toContain("SHARED-SENDER DEPENDENCY");
  });
  it("The Campaign Registry is named beside Twilio, with retention criteria and both policies linked, and no period (Privacy addendum A)", () => {
    const t = flat("app/privacy/page.tsx");
    expect(t).toContain("The Campaign Registry (registration of a studio's texting number with US carriers, when enabled by practitioner)");
    expect(t).toContain(
      "Twilio and The Campaign Registry keep the registration details of a studio's texting program, such as the studio's business details and sample messages, under their own privacy policies, and Hone cannot promise to delete them there.",
    );
    expect(t).toContain('href="https://www.twilio.com/en-us/legal/privacy"');
    expect(t).toContain('href="https://www.campaignregistry.com/privacy-policy/"');
    const para = t.slice(t.indexOf("Twilio and The Campaign Registry keep"), t.indexOf("Twilio and The Campaign Registry keep") + 600);
    expect(para).not.toMatch(/\b\d+\s*(day|month|year)s?\b/i);
  });
  it("removal requests: wording B (Sam's choice) and the minimum-data sentence, never option C", () => {
    const t = flat("app/privacy/page.tsx");
    expect(t).toContain(
      "Because this record is what keeps us from texting you again, we keep it even when you ask us to delete your information. You can still email privacy@hone.care with questions about it. We keep only what we need to honour your opt-out.",
    );
    expect(t).not.toContain("If you want this record deleted");
  });
  it("no page claims a fixed SMS retention period, an automatic purge or automatic deletion", () => {
    for (const f of PAGES) {
      const t = flat(f);
      expect(t, f).not.toMatch(/years after your last (STOP|START)/i);
      expect(t, f).not.toMatch(/automatically (delete|erase|purge)/i);
    }
  });
});
