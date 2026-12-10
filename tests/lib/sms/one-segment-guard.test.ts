import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import * as templates from "@/lib/sms/templates";
import { APPOINTMENT_SMS_HELP_REPLY } from "@/lib/sms/appointment-sms-copy";
import { GSM7_SEGMENT_UNITS, gsm7Units } from "@/lib/sms/gsm7";
import { SMS_SHORT_ID_LENGTH, SMS_SHORT_LINK_PATH } from "@/lib/sms/short-links";
import { invitationSmsDeadlineLabel } from "@/lib/waitlist/invitation-deadline";

// Every text Hone composes must be ONE GSM-7 segment: at most 160 GSM-7 units and no character outside GSM-7 (one curly quote
// or emoji turns the whole text into UCS-2, 70 characters a segment). Worst case: the production origin, a real-length short
// id, every timezone in both seasons at the longest weekday, month and time, and studio names up to 100 characters with
// characters GSM-7 cannot carry. No template carries a client's name, so there is no name input to vary.
const ORIGIN = "https://hone.care";
const SHORT = `${ORIGIN}${SMS_SHORT_LINK_PATH}${"Z".repeat(SMS_SHORT_ID_LENGTH)}`;
const SHORT_TEXT = SHORT.replace(/^https:\/\//, "");
const STUDIOS = [
  "",
  "Hone",
  "Willow Electrolysis",
  "Ça’va “Électrolyse” ✨ & Laser Hair Removal Clinic of Greater Saskatoon and Surrounding Area, Ltd.".slice(0, 100),
  "W".repeat(100),
  "Ten Words That Keep Going And Going And Going And Going Past Any Budget",
];
const ZONES = (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone");
// A Wednesday in September (longest short weekday and month do not matter, but the longest hour and day do: 12:30, two-digit
// day) and a January date, so both daylight and standard time are rendered.
const INSTANTS = ["2026-09-30T04:30:00Z", "2026-09-30T16:30:00Z", "2026-01-28T04:30:00Z", "2026-01-28T16:30:00Z"].map((s) => new Date(s));

type Render = () => Iterable<{ label: string; text: string; links: string[] }>;
function* appointment(build: (p: templates.ReminderSmsInput & templates.BookingConfirmationSmsInput) => string) {
  for (const studioName of STUDIOS) for (const timezone of ZONES) for (const startsAt of INSTANTS) {
    yield {
      label: `${timezone} ${startsAt.toISOString()} ${studioName.length}`,
      text: build({ studioName, startsAt, timezone, intakeUrl: SHORT, manageUrl: SHORT }),
      links: [SHORT_TEXT, SHORT_TEXT],
    };
  }
}

const CASES: Record<string, Render> = {
  buildBookingConfirmationSms: () => appointment(templates.buildBookingConfirmationSms),
  build24hReminderSms: () => appointment(templates.build24hReminderSms),
  build2hReminderSms: () => appointment(templates.build2hReminderSms),
  *buildWaitlistInvitationSms() {
    for (const studioName of STUDIOS) for (const tz of ZONES) for (const at of INSTANTS) {
      yield {
        label: `${tz} ${at.toISOString()} ${studioName.length}`,
        text: templates.buildWaitlistInvitationSms({ studioName, invitationUrl: SHORT, expiresAtLabel: invitationSmsDeadlineLabel(at, tz) }),
        links: [SHORT_TEXT],
      };
    }
  },
  *buildWaitlistJoinAckSms() {
    for (const studioName of STUDIOS) yield { label: String(studioName.length), text: templates.buildWaitlistJoinAckSms({ studioName }), links: [] };
  },
};
const CONSTANTS: Record<string, string> = { APPOINTMENT_SMS_HELP_REPLY };

describe("every SMS template fits ONE GSM-7 segment in the worst case", () => {
  it("covers every builder by enumeration: a new build*Sms export fails here until it has a worst case", () => {
    const builders = Object.keys(templates).filter((k) => /^build\w*Sms$/.test(k)).sort();
    expect(builders.length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(CASES).sort()).toEqual(builders);
  });

  it.each(Object.keys(CASES))("%s: at most 160 GSM-7 units, no other character, every link whole", (name) => {
    const over: string[] = [];
    let worst = 0;
    let n = 0;
    for (const { label, text, links } of CASES[name]()) {
      n += 1;
      const units = gsm7Units(text);
      if (units === null || units > GSM7_SEGMENT_UNITS) over.push(`${label} (${units ?? "non-GSM-7"}): ${text}`);
      worst = Math.max(worst, units ?? Infinity);
      let at = 0;
      for (const link of links) {
        const i = text.indexOf(link, at);
        if (i < 0 || !/^(\s|$)/.test(text.slice(i + link.length))) over.push(`${label}: link cut or missing: ${text}`);
        at = i + link.length;
      }
    }
    expect(n).toBeGreaterThan(0);
    expect(over.slice(0, 5)).toEqual([]);
    expect(worst).toBeLessThanOrEqual(GSM7_SEGMENT_UNITS);
  }, 60_000);

  it.each(Object.keys(CONSTANTS))("%s is one GSM-7 segment", (name) => {
    const units = gsm7Units(CONSTANTS[name]);
    expect(units).not.toBeNull();
    expect(units as number).toBeLessThanOrEqual(GSM7_SEGMENT_UNITS);
  });

  it("a long fallback link is never cut, and the text stays GSM-7 even when it no longer fits one segment", () => {
    const long = `${ORIGIN}/manage/${"e".repeat(114)}.${"s".repeat(43)}`;
    const text = templates.buildBookingConfirmationSms({
      studioName: STUDIOS[3], startsAt: INSTANTS[0], timezone: "America/Toronto", intakeUrl: long, manageUrl: long,
    });
    expect(text.split(long)).toHaveLength(3);
    expect(gsm7Units(text)).not.toBeNull();
  });
});

// The texts Hone sends are composed in exactly these files. A new sender fails here until its body comes from a registered
// template (above) and it is listed.
const SENDERS: Record<string, string> = {
  "lib/sms/send-appointment.ts": "./templates",
  "lib/waitlist/delivery/sms.ts": "@/lib/sms/templates",
  "lib/waitlist/delivery/join-ack-sms.ts": "@/lib/sms/templates",
  "app/api/twilio/inbound-sms/route.ts": "@/lib/sms/appointment-sms-copy",
};
// Exempt, with the reason: the operator-run sender provisioning test takes an operator-supplied test body and has no app caller.
const EXEMPT: Record<string, string> = {
  "lib/sms/provisioning.ts": "sendProvisioningTest body is supplied by the operator console; no client receives it",
  "lib/sms/adoption.ts": "sendProvisioningTest body is supplied by the operator console; no client receives it",
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return name === "node_modules" ? [] : sources(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe("every outbound text comes from a registered template", () => {
  const files = [...sources("app"), ...sources("lib")].filter((f) => !f.startsWith(path.join("lib", "sms", "provider")));
  const sending = files.filter((f) => /\bsendSmsSafely\(|\.sendProvisioningTest\(|<Response><Message>/.test(readFileSync(f, "utf8")));
  const defining = "lib/sms/twilio.ts";

  it("the set of files that send a text is exactly the registered senders and exemptions", () => {
    expect(sending.filter((f) => f !== defining).sort()).toEqual([...Object.keys(SENDERS), ...Object.keys(EXEMPT)].sort());
  });

  it.each(Object.entries(SENDERS))("%s takes its body from %s", (file, from) => {
    expect(readFileSync(file, "utf8")).toContain(`from "${from}"`);
  });
});
