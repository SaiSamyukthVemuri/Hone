import { onlyHoneCanCorrect } from "./toll-free-rejections";

export type CarrierAnswer = { codes: readonly number[]; correctBy: string | null; closed: boolean };
export type Correction = { kind: "open"; by: string | null } | { kind: "late" } | { kind: "with_hone" };

const LEAD = "Carrier codes:";
const CODES_MAX = 250;

// Constraint: 0217 allows 300 characters; codes and a day only, provider text is never stored or shown.
export function writeCarrierAnswer({ codes, correctBy, closed }: CarrierAnswer): string {
  let out = LEAD;
  for (const [i, code] of codes.entries()) {
    const next = `${out}${i === 0 ? " " : ", "}${code}`;
    if (next.length > CODES_MAX) break;
    out = next;
  }
  if (codes.length === 0) out += " none given";
  return `${out}${correctBy || closed ? "." : ""}${correctBy ? ` Correct by ${correctBy}.` : ""}${closed ? " Closed." : ""}`;
}

export function readCarrierAnswer(recorded: string | null | undefined): CarrierAnswer {
  const text = recorded ?? "";
  const by = / Correct by (\d{4}-\d{2}-\d{2}T[\d:.]+Z)\./.exec(text)?.[1] ?? null;
  const codes = (text.split(" Correct by ")[0]!.match(/\b\d{5}\b/g) ?? []).map(Number);
  return { codes: [...new Set(codes)], correctBy: by && !Number.isNaN(Date.parse(by)) ? by : null, closed: / Closed\.$/.test(text) };
}

const passed = (iso: string | null, now: Date) => iso !== null && Date.parse(iso) <= now.getTime();

// Constraint: only Twilio's own answer opens a correction; anything it would refuse stays with Hone.
export function correctionFor(status: string, answer: CarrierAnswer, now: Date): Correction {
  if (answer.closed || onlyHoneCanCorrect(answer.codes)) return { kind: "with_hone" };
  if (passed(answer.correctBy, now)) return { kind: "late" };
  return status === "requires_information" ? { kind: "open", by: answer.correctBy } : { kind: "with_hone" };
}

const sameCodes = (a: CarrierAnswer, b: CarrierAnswer) => a.codes.length === b.codes.length && a.codes.every((code) => b.codes.includes(code));

export function sameDecision(a: CarrierAnswer, b: CarrierAnswer): boolean {
  return sameCodes(a, b) && (a.correctBy === null || b.correctBy === null || a.correctBy === b.correctBy);
}

// Constraint: a day that has passed is kept, so a request that ran out differs from one never open to changes.
export function nextCarrierAnswer(
  reading: { editAllowed: boolean; editExpiration: string | null; codes: readonly number[] },
  before: CarrierAnswer | null,
  now: Date,
): CarrierAnswer {
  // Constraint: compared as it is stored, or a long list of codes would look like a new answer at every check.
  const { codes } = readCarrierAnswer(writeCarrierAnswer({ codes: reading.codes, correctBy: null, closed: false }));
  const fresh: CarrierAnswer = { codes, correctBy: reading.editExpiration, closed: false };
  const sameReasons = before !== null && sameCodes(before, fresh) ? before : null;
  const kept = before !== null && (sameDecision(before, fresh) || passed(before.correctBy, now)) ? before.correctBy : null;
  if (reading.editAllowed) {
    const newDay = fresh.correctBy !== null && fresh.correctBy !== sameReasons?.correctBy;
    return { codes, correctBy: fresh.correctBy ?? kept, closed: sameReasons?.closed === true && !newDay };
  }
  // Constraint: without changes allowed, a day Twilio names later opens nothing and is no news.
  const last = kept ?? (sameReasons ? null : fresh.correctBy);
  return { codes, correctBy: passed(last, now) ? last : null, closed: sameReasons?.closed === true };
}

const EARLIEST_ZONE = "Pacific/Honolulu";

// Constraint: with no readable time zone, the zone where the day falls earliest; never a day too late.
export function correctByLabel(iso: string, timeZone: string | null): string {
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(iso)).replace(/\s/g, " ");
  try {
    return format(timeZone || EARLIEST_ZONE);
  } catch {
    return format(EARLIEST_ZONE);
  }
}
