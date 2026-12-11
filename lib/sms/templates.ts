import { localLongDate, localTimeString12h } from "@/lib/booking/tz";
import { GSM7_SEGMENT_UNITS, gsm7CharUnits, gsm7Units } from "./gsm7";

export type BookingConfirmationSmsInput = {
  studioName: string;
  startsAt: Date;
  timezone: string;
  intakeUrl: string | null;
  manageUrl: string | null;
  shortUrl?: string | null;
};

export type ReminderSmsInput = {
  studioName: string;
  startsAt: Date;
  timezone: string;
  manageUrl: string | null;
  intakeUrl?: string | null;
  shortUrl?: string | null;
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
const STUDIO_FALLBACK = "Your clinic";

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

function shortLinkLabel(intakeUrl: string | null | undefined, manageUrl: string | null | undefined): string {
  if (intakeUrl && manageUrl) return "Intake & manage";
  return intakeUrl ? "Intake form" : "Manage";
}

// Constraint: only the studio name gives way (GSM-7, cut to fit one segment); the link is never cut.
function fitStudio(studioName: string, render: (studio: string) => string): string {
  const fixed = gsm7Units(render("")) ?? GSM7_SEGMENT_UNITS;
  return render(smsStudioLabel(studioName, Math.max(GSM7_SEGMENT_UNITS - fixed, MIN_STUDIO_LABEL_UNITS), STUDIO_FALLBACK));
}

const MIN_STUDIO_LABEL_UNITS = 8;

export function buildBookingConfirmationSms(
  p: BookingConfirmationSmsInput,
): string {
  if (p.shortUrl) {
    const moment = smsMoment(p.startsAt, p.timezone);
    const label = shortLinkLabel(p.intakeUrl, p.manageUrl);
    return fitStudio(p.studioName, (studio) => `${studio}: booked ${moment}. ${label}: ${p.shortUrl} ${REPLY_DISCLOSURE}`);
  }
  const moment = appointmentMoment(p.startsAt, p.timezone);
  const head = `${p.studioName}: confirmed for ${moment}`;
  const intake = p.intakeUrl ? `Intake: ${p.intakeUrl}` : null;
  const manage = p.manageUrl ? `Manage appointment: ${p.manageUrl}` : null;
  const body = joinParts([head, intake, manage]);
  return `${body}. ${REPLY_DISCLOSURE}`;
}

export function build24hReminderSms(p: ReminderSmsInput): string {
  if (p.shortUrl) {
    const moment = smsMoment(p.startsAt, p.timezone);
    const label = shortLinkLabel(p.intakeUrl, p.manageUrl);
    return fitStudio(p.studioName, (studio) => `Reminder: ${studio}, ${moment}. ${label}: ${p.shortUrl} ${REPLY_DISCLOSURE}`);
  }
  const moment = appointmentMoment(p.startsAt, p.timezone);
  const head = `Reminder from ${p.studioName}: appointment ${moment}`;
  const intake = p.intakeUrl
    ? `Please complete your intake form before your visit: ${p.intakeUrl}`
    : null;
  const manage = p.manageUrl ? `Manage appointment: ${p.manageUrl}` : null;
  const body = joinParts([head, intake, manage]);
  return `${body}. ${REPLY_DISCLOSURE}`;
}

export function build2hReminderSms(p: ReminderSmsInput): string {
  if (p.shortUrl) {
    const time = smsTime(p.startsAt, p.timezone);
    const label = shortLinkLabel(p.intakeUrl, p.manageUrl);
    return fitStudio(p.studioName, (studio) => `${studio}: today at ${time}. ${label}: ${p.shortUrl} ${REPLY_DISCLOSURE}`);
  }
  const head = `Today's appointment with ${p.studioName} is at ${
    localTimeString12h(p.startsAt, p.timezone)
  }`;
  const intake = p.intakeUrl
    ? `If you haven't already, please complete your intake form: ${p.intakeUrl}`
    : null;
  const manage = p.manageUrl ? `Manage appointment: ${p.manageUrl}` : null;
  const body = joinParts([head, intake, manage]);
  return `${body}. ${REPLY_DISCLOSURE}`;
}

export type WaitlistInvitationSmsInput = {
  studioName: string;
  invitationUrl: string;
  expiresAtLabel: string;
  shortUrl?: string | null;
  shortExpiresAtLabel?: string;
};

export function buildWaitlistInvitationSms(p: WaitlistInvitationSmsInput): string {
  if (p.shortUrl) {
    const deadline = toGsm7(p.shortExpiresAtLabel ?? p.expiresAtLabel);
    return fitStudio(p.studioName, (studio) => `${studio} waitlist: book by ${deadline}: ${p.shortUrl} ${REPLY_DISCLOSURE}`);
  }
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
const SHORT_LINK_TRAILING_SEPARATORS = /[ ,&+:;\/\\|(\[{<_~*#=-]+$/;
const FUNCTION_WORD = /^(?:\p{Ll}{1,3}|&)$/u;
const TOKEN_BREAK = /[ -]/;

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

function hasUnmatchedOpener(label: string): boolean {
  const open: string[] = [];
  let quotes = 0;
  for (const c of label) {
    if (c === "(" || c === "[" || c === "{") open.push(c);
    else if ((c === ")" && open.at(-1) === "(") || (c === "]" && open.at(-1) === "[") || (c === "}" && open.at(-1) === "{")) open.pop();
    else if (c === '"') quotes += 1;
  }
  return open.length > 0 || quotes % 2 === 1;
}

function hardCutToUnits(label: string, budget: number): string {
  let units = 0;
  let out = "";
  for (const c of label) {
    const u = gsm7CharUnits(c) ?? Infinity;
    if (units + u > budget) break;
    units += u;
    out += c;
  }
  return out.replace(SHORT_LINK_TRAILING_SEPARATORS, "");
}

function shortLinkWithinUnits(label: string, budget: number): string {
  if ((gsm7Units(label) ?? Infinity) <= budget) return label;
  const chars = [...label];
  const tokenEnds = chars.flatMap((c, i) =>
    !TOKEN_BREAK.test(c) && (i + 1 === chars.length || TOKEN_BREAK.test(chars[i + 1])) ? [i + 1] : [],
  );
  let kept = "";
  for (const end of tokenEnds) {
    const prefix = chars.slice(0, end).join("");
    if ((gsm7Units(prefix) ?? Infinity) > budget) break;
    kept = prefix;
  }
  for (;;) {
    kept = kept.replace(SHORT_LINK_TRAILING_SEPARATORS, "");
    const lastBreak = Math.max(kept.lastIndexOf(" "), kept.lastIndexOf("-"));
    if (lastBreak < 0) break;
    if (!FUNCTION_WORD.test(kept.slice(lastBreak + 1)) && !hasUnmatchedOpener(kept)) break;
    kept = kept.slice(0, lastBreak);
  }
  if (LETTER_OR_DIGIT.test(kept)) return kept;
  const first = chars.slice(0, tokenEnds[0] ?? chars.length).join("");
  return LETTER_OR_DIGIT.test(first) && (gsm7Units(first) ?? Infinity) <= budget ? first : hardCutToUnits(label, budget);
}

function toGsm7(text: string): string {
  let out = "";
  for (const c of text.normalize("NFC")) out += gsm7LabelChar(c);
  return out.replace(/ {2,}/g, " ").trim();
}

export function smsStudioLabel(studioName: string | null | undefined, budget: number, fallback: string): string {
  const raw = typeof studioName === "string" ? studioName : "";
  const label = shortLinkWithinUnits(toGsm7(raw), budget);
  return LETTER_OR_DIGIT.test(label) ? label : fallback;
}

export function buildWaitlistJoinAckSms(p: WaitlistJoinAckSmsInput): string {
  return `${joinAckSenderLabel(p.studioName)}${JOIN_ACK_COPY}`;
}
