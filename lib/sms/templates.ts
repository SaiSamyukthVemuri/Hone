import { GSM7_SEGMENT_UNITS, gsm7CharUnits, gsm7Units } from "./gsm7";

export type BookingConfirmationSmsInput = {
  studioName: string;
  startsAt: Date;
  timezone: string;
  intakeUrl: string | null;
  manageUrl: string | null;
};

export type ReminderSmsInput = {
  studioName: string;
  startsAt: Date;
  timezone: string;
  manageUrl: string | null;
  intakeUrl?: string | null;
};

const REPLY_DISCLOSURE = "Reply STOP to opt out.";
const STUDIO_FALLBACK = "Your clinic";
const SHORT_LINK_URL = /^https?:\/\/([^/\s]+\/i\/[A-Za-z0-9_-]{22})$/;

// Constraint: a short link drops its scheme so two fit one segment; a long fallback link keeps it.
export function smsLinkText(url: string): string {
  const m = url.match(SHORT_LINK_URL);
  return m ? m[1] : url;
}

function smsMoment(startsAt: Date, timezone: string): string {
  return toGsm7(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(startsAt),
  );
}

function smsTime(startsAt: Date, timezone: string): string {
  return toGsm7(
    new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit", hour12: true }).format(startsAt),
  );
}

function linkParts(intakeUrl: string | null | undefined, manageUrl: string | null | undefined): string {
  const intake = intakeUrl ? ` Intake: ${smsLinkText(intakeUrl)}` : "";
  const manage = manageUrl ? ` Manage: ${smsLinkText(manageUrl)}` : "";
  return `${intake}${manage}`;
}

// Constraint: only the studio name gives way (GSM-7, cut to fit one segment); a link is never cut.
function fitStudio(studioName: string, render: (studio: string) => string): string {
  const fixed = gsm7Units(render("")) ?? GSM7_SEGMENT_UNITS;
  return render(smsStudioLabel(studioName, Math.max(GSM7_SEGMENT_UNITS - fixed, MIN_STUDIO_LABEL_UNITS), STUDIO_FALLBACK));
}

const MIN_STUDIO_LABEL_UNITS = 8;

export function buildBookingConfirmationSms(p: BookingConfirmationSmsInput): string {
  const moment = smsMoment(p.startsAt, p.timezone);
  const links = linkParts(p.intakeUrl, p.manageUrl);
  return fitStudio(p.studioName, (studio) => `${studio}: booked ${moment}.${links} ${REPLY_DISCLOSURE}`);
}

export function build24hReminderSms(p: ReminderSmsInput): string {
  const moment = smsMoment(p.startsAt, p.timezone);
  const links = linkParts(p.intakeUrl, p.manageUrl);
  return fitStudio(p.studioName, (studio) => `Reminder: ${studio}, ${moment}.${links} ${REPLY_DISCLOSURE}`);
}

export function build2hReminderSms(p: ReminderSmsInput): string {
  const time = smsTime(p.startsAt, p.timezone);
  const links = linkParts(p.intakeUrl, p.manageUrl);
  return fitStudio(p.studioName, (studio) => `${studio}: today at ${time}.${links} ${REPLY_DISCLOSURE}`);
}

export type WaitlistInvitationSmsInput = {
  studioName: string;
  invitationUrl: string;
  expiresAtLabel: string;
};

export function buildWaitlistInvitationSms(p: WaitlistInvitationSmsInput): string {
  const deadline = toGsm7(p.expiresAtLabel);
  const link = smsLinkText(p.invitationUrl);
  return fitStudio(
    p.studioName,
    (studio) => `${studio} waitlist: you're invited to book. Choose a time by ${deadline}: ${link} ${REPLY_DISCLOSURE}`,
  );
}

export type WaitlistJoinAckSmsInput = {
  studioName: string;
};

const JOIN_ACK_COPY =
  ": you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out.";
const JOIN_ACK_LABEL_FALLBACK = "Your clinic";
const JOIN_ACK_LABEL_BUDGET = GSM7_SEGMENT_UNITS - (gsm7Units(JOIN_ACK_COPY) ?? GSM7_SEGMENT_UNITS);

const fromCode = (code: number) => String.fromCharCode(code);
const GSM7_PUNCTUATION = new Map<string, string>([
  ...[0x2018, 0x2019, 0x201a, 0x201b, 0x02bc, 0x2032].map((c): [string, string] => [fromCode(c), "'"]),
  ...[0x201c, 0x201d, 0x201e, 0x201f, 0x2033].map((c): [string, string] => [fromCode(c), '"']),
  ...[0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212].map((c): [string, string] => [fromCode(c), "-"]),
  [fromCode(0x2026), "..."],
]);
const LATIN_TRANSLITERATION = new Map<string, string>([
  ["œ", "oe"],
  ["Œ", "OE"],
  ["ł", "l"],
  ["Ł", "L"],
  ["đ", "d"],
  ["Đ", "D"],
  ["ı", "i"],
]);
const WHITESPACE_OR_CONTROL = /[\p{White_Space}\p{Cc}]/u;
const INVISIBLE_OR_MARK = /[\p{Cf}\p{M}]/u;
const MARKS = /\p{M}/gu;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const TRAILING_SEPARATORS = /[ ,&+:;\/-]+$/;

function gsm7LabelChar(c: string): string {
  if (WHITESPACE_OR_CONTROL.test(c)) return " ";
  if (gsm7CharUnits(c) !== null) return c;
  const punctuation = GSM7_PUNCTUATION.get(c);
  if (punctuation !== undefined) return punctuation;
  if (INVISIBLE_OR_MARK.test(c)) return "";
  const base = c.normalize("NFKD").replace(MARKS, "");
  if (base !== "" && base !== c && gsm7Units(base) !== null) return base;
  return LATIN_TRANSLITERATION.get(c) ?? "";
}

function withinUnits(label: string, budget: number): string {
  if ((gsm7Units(label) ?? Infinity) <= budget) return label;
  const chars = [...label];
  let units = 0;
  let cut = 0;
  for (; cut < chars.length; cut++) {
    const u = gsm7CharUnits(chars[cut]) ?? Infinity;
    if (units + u > budget) break;
    units += u;
  }
  let prefix = chars.slice(0, cut).join("");
  if (chars[cut] !== " ") {
    const lastSpace = prefix.lastIndexOf(" ");
    if (lastSpace > 0) prefix = prefix.slice(0, lastSpace);
  }
  return prefix.replace(TRAILING_SEPARATORS, "");
}

function toGsm7(text: string): string {
  let out = "";
  for (const c of text.normalize("NFC")) out += gsm7LabelChar(c);
  return out.replace(/ {2,}/g, " ").trim();
}

export function smsStudioLabel(studioName: string | null | undefined, budget: number, fallback: string): string {
  const raw = typeof studioName === "string" ? studioName : "";
  const label = withinUnits(toGsm7(raw), budget);
  return LETTER_OR_DIGIT.test(label) ? label : fallback;
}

export function buildWaitlistJoinAckSms(p: WaitlistJoinAckSmsInput): string {
  return `${smsStudioLabel(p.studioName, JOIN_ACK_LABEL_BUDGET, JOIN_ACK_LABEL_FALLBACK)}${JOIN_ACK_COPY}`;
}
