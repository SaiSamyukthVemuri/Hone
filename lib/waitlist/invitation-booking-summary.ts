import { OUTCOME_DECLINED_LABEL, OUTCOME_EXPIRED_LABEL, OUTCOME_RELEASED_LABEL } from "@/lib/waitlist/invitation-history";

export const SUMMARY_PERIOD_DAYS = 30;

export const NOT_AVAILABLE = "Not available";
export const NOT_TRACKED = "Not tracked";
export const ATTRIBUTION_UNAVAILABLE = "Booking attribution unavailable";
export const OTHER_NOT_ATTRIBUTABLE = "Other or not attributable";

export type Count = number | null;

export type CommandCounts = {
  invitationsTotal: number;
  peopleInvited: number;
  bookedLinkedLive: number;
  bookedThenCancelled: number;
  convertedUnlinked: number;
};

export type OutcomeCounts = {
  total: Count;
  declined: Count;
  linkUsed: Count;
  expiredRecorded: Count;
  released: Count;
  open: Count;
  deadlinePassed: Count;
};

export type SummaryInput = {
  periodStartIso: string;
  command: CommandCounts | null;
  outcomes: OutcomeCounts;
};

export type SummaryRow = {
  key: string;
  label: string;
  value: Count;
  fixedText?: string;
  nested?: boolean;
  note?: string;
};

export type InvitationBookingSummary = {
  periodStartIso: string;
  invitationsSent: Count;
  peopleInvited: Count;
  rows: SummaryRow[];
  inconsistent: boolean;
  bookingUnavailable: boolean;
};

const sum = (...xs: Count[]): Count => (xs.some((x) => x === null) ? null : (xs as number[]).reduce((a, b) => a + b, 0));

export function expiredCount(o: OutcomeCounts): Count {
  return sum(o.expiredRecorded, o.deadlinePassed);
}

export function buildInvitationBookingSummary(input: SummaryInput): InvitationBookingSummary {
  const { command, outcomes: o } = input;
  const sent: Count = command ? command.invitationsTotal : o.total;
  const expired = expiredCount(o);
  const bookingUnavailable = command === null;

  const rows: SummaryRow[] = [];
  let inconsistent = false;

  rows.push({ key: "link-used", label: "Link used", value: o.linkUsed });
  const x = command ? command.bookedLinkedLive : null;
  const y = command ? command.bookedThenCancelled : null;
  const u = command ? command.convertedUnlinked : null;
  rows.push({ key: "booked", label: "Booked through this invitation, still booked", value: x, nested: true });
  rows.push({ key: "booked-cancelled", label: "Booked through this invitation, then cancelled", value: y, nested: true });
  rows.push({
    key: "attribution-unavailable",
    label: ATTRIBUTION_UNAVAILABLE,
    value: u,
    nested: true,
    note: "The invitation was used and the person was later booked, but no booking is recorded against this invitation, so it is not counted as booked.",
  });
  const known = sum(x, y, u);
  const rest = o.linkUsed === null || known === null ? null : o.linkUsed - known;
  if (rest !== null && rest < 0) inconsistent = true;
  rows.push({
    key: "link-used-other",
    label: OTHER_NOT_ATTRIBUTABLE,
    value: rest === null ? null : Math.max(0, rest),
    nested: true,
    note: "The link was used but no booking is recorded for it, or it cannot be attributed.",
  });

  rows.push({ key: "declined", label: OUTCOME_DECLINED_LABEL, value: o.declined });
  rows.push({ key: "expired", label: OUTCOME_EXPIRED_LABEL, value: expired });
  rows.push({ key: "released", label: OUTCOME_RELEASED_LABEL, value: o.released });
  rows.push({ key: "open", label: "Still open", value: o.open });

  const listed = sum(o.linkUsed, o.declined, expired, o.released, o.open);
  const left = sent === null || listed === null ? null : sent - listed;
  if (left !== null && left < 0) inconsistent = true;
  rows.push({
    key: "other",
    label: OTHER_NOT_ATTRIBUTABLE,
    value: left === null ? null : Math.max(0, left),
    note: "Invitations that match none of the outcomes above.",
  });

  rows.push({ key: "email-opens", label: "Email opens", value: null, fixedText: NOT_TRACKED });
  rows.push({ key: "page-visits", label: "Booking-page visits", value: null, fixedText: NOT_TRACKED });

  return {
    periodStartIso: input.periodStartIso,
    invitationsSent: sent,
    peopleInvited: command ? command.peopleInvited : null,
    rows,
    inconsistent,
    bookingUnavailable,
  };
}

export function periodStart(nowMs: number, days: number = SUMMARY_PERIOD_DAYS): string {
  return new Date(nowMs - days * 86_400_000).toISOString();
}

export function periodLabel(startIso: string, timeZone: string): string {
  let when: string;
  try {
    when = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(new Date(startIso));
  } catch {
    when = startIso.slice(0, 10);
  }
  return `Invitations sent in the last ${SUMMARY_PERIOD_DAYS} days (since ${when}, up to now)`;
}

export function countText(n: Count): string {
  return n === null ? NOT_AVAILABLE : String(n);
}
