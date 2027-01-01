import { localLongDate, localTimeString12h } from "@/lib/booking/tz";
import { GSM7_SEGMENT_UNITS, gsm7CharUnits, gsm7Units } from "./gsm7";

export type AppointmentReplyPolicy = "legacy" | "managed";

export type BookingConfirmationSmsInput = {
  replyPolicy?: AppointmentReplyPolicy;
  studioName: string;
  startsAt: Date;
  timezone: string;
  intakeUrl: string | null;
  manageUrl: string | null;
};

export type ReminderSmsInput = {
  replyPolicy?: AppointmentReplyPolicy;
  studioName: string;
  startsAt: Date;
  timezone: string;
  manageUrl: string | null;
  intakeUrl?: string | null;
};

function appointmentMoment(startsAt: Date, timezone: string): string {
  const long = localLongDate(startsAt, timezone);
  const withoutYear = long.replace(/,\s*\d{4}$/, "");
  const time = localTimeString12h(startsAt, timezone);
  return `${withoutYear} at ${time}`;
}

function joinParts(parts: ReadonlyArray<string | null>): string {
  const filtered = parts.filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );
  return filtered.join(". ");
}

const REPLY_DISCLOSURE = "Do not reply here except STOP to opt out.";

function appointmentReplies(policy: AppointmentReplyPolicy = "legacy"): string {
  return policy === "managed" ? "Reply STOP to opt out or HELP for help." : REPLY_DISCLOSURE;
}

export function buildBookingConfirmationSms(
  p: BookingConfirmationSmsInput,
): string {
  const moment = appointmentMoment(p.startsAt, p.timezone);
  const head = `${p.studioName}: confirmed for ${moment}`;
  const intake = p.intakeUrl ? `Intake: ${p.intakeUrl}` : null;
  const manage = p.manageUrl ? `Manage appointment: ${p.manageUrl}` : null;
  const body = joinParts([head, intake, manage]);
  return `${body}. ${appointmentReplies(p.replyPolicy)}`;
}

export function build24hReminderSms(p: ReminderSmsInput): string {
  const moment = appointmentMoment(p.startsAt, p.timezone);
  const head = `Reminder from ${p.studioName}: appointment ${moment}`;
  const intake = p.intakeUrl
    ? `Please complete your intake form before your visit: ${p.intakeUrl}`
    : null;
  const manage = p.manageUrl ? `Manage appointment: ${p.manageUrl}` : null;
  const body = joinParts([head, intake, manage]);
  return `${body}. ${appointmentReplies(p.replyPolicy)}`;
}

export function build2hReminderSms(p: ReminderSmsInput): string {
  const head = `Today's appointment with ${p.studioName} is at ${
    localTimeString12h(p.startsAt, p.timezone)
  }`;
  const intake = p.intakeUrl
    ? `If you haven't already, please complete your intake form: ${p.intakeUrl}`
    : null;
  const manage = p.manageUrl ? `Manage appointment: ${p.manageUrl}` : null;
  const body = joinParts([head, intake, manage]);
  return `${body}. ${appointmentReplies(p.replyPolicy)}`;
}

export type WaitlistInvitationSmsInput = {
  studioName: string;
  invitationUrl: string;
  expiresAtLabel: string;
};

export function buildWaitlistInvitationSms(p: WaitlistInvitationSmsInput): string {
  const studio = p.studioName.trim() || "Your clinic";
  const head = `${studio}: you're invited to book a consultation from the waitlist`;
  const action = `Choose a time by ${p.expiresAtLabel}: ${p.invitationUrl}`;
  return `${joinParts([head, action])} ${REPLY_DISCLOSURE}`;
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

function joinAckSenderLabel(studioName: string | null | undefined): string {
  const raw = typeof studioName === "string" ? studioName : "";
  let label = "";
  for (const c of raw.normalize("NFC")) label += gsm7LabelChar(c);
  label = withinUnits(label.replace(/ {2,}/g, " ").trim(), JOIN_ACK_LABEL_BUDGET);
  return LETTER_OR_DIGIT.test(label) ? label : JOIN_ACK_LABEL_FALLBACK;
}

export function buildWaitlistJoinAckSms(p: WaitlistJoinAckSmsInput): string {
  return `${joinAckSenderLabel(p.studioName)}${JOIN_ACK_COPY}`;
}
