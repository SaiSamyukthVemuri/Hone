import { localDateString } from "@/lib/booking/tz";
import type { LocalDate } from "@/lib/business-analytics/period";
import { beyondUsualInterval, clientHistories, type VisitFact } from "@/lib/business-analytics/visit-metrics";
import type { StoredDismissal } from "@/lib/dashboard/attention-dismissal";

export type FollowUpReason = "overdue" | "no_next_visit" | "cancelled" | "consultation";
export const FOLLOW_UP_REASONS: readonly FollowUpReason[] = ["overdue", "no_next_visit", "cancelled", "consultation"];
export type RestingReason = "paused" | "finished";

export type FollowUpClient = { id: string; displayName: string; pausedAt: string | null };
export type FollowUpAppointment = { id: string; clientId: string; startsAt: string; status: string; serviceId: string | null; bookedAt: string | null; cancelledAt: string | null; cancelledBy: string | null; moved: boolean };
export type FollowUpPlan = { clientId: string; status: string; closedAt: string | null };

export type ContactAnswer = "yes" | "no" | "unknown";

export type FollowUpRow = {
  clientId: string;
  name: string;
  reason: FollowUpReason | RestingReason;
  eventDate: LocalDate | null;
  lastVisitDate: LocalDate | null;
  usualGapDays: number | null;
  openVisitDate: LocalDate | null;
  cancelledVisitDate: LocalDate | null;
  missedVisitDate: LocalDate | null;
  contact: ContactAnswer | null;
  contactAppointmentId: string | null;
  contactVisitDate: LocalDate | null;
  nextVisitDate: LocalDate | null;
  sourceAppointmentId: string | null;
  stamp: string;
};

export type FollowUpLists = { followUp: FollowUpRow[]; paused: FollowUpRow[]; finished: FollowUpRow[] };

type Dated = FollowUpAppointment & { date: LocalDate; at: number; cancelAt: number };

const bookedAfter = (a: Dated, at: number) => a.bookedAt !== null && Date.parse(a.bookedAt) > at;

function newestFirst(a: FollowUpRow, b: FollowUpRow): number {
  const x = a.eventDate ?? "";
  const y = b.eventDate ?? "";
  if (x !== y) return x < y ? 1 : -1;
  return a.name.localeCompare(b.name) || a.clientId.localeCompare(b.clientId);
}

export function buildFollowUps(input: {
  clients: readonly FollowUpClient[];
  appointments: readonly FollowUpAppointment[];
  plans: readonly FollowUpPlan[];
  consultationServiceIds: ReadonlySet<string>;
  timezone: string;
  todayLocal: LocalDate;
}): FollowUpLists {
  const { todayLocal, timezone, consultationServiceIds } = input;
  const byClient = new Map<string, Dated[]>();
  for (const a of input.appointments) {
    const start = new Date(a.startsAt);
    const cancelAt = a.cancelledAt === null ? NaN : Date.parse(a.cancelledAt);
    const dated = { ...a, date: localDateString(start, timezone), at: start.getTime(), cancelAt: Number.isFinite(cancelAt) ? cancelAt : start.getTime() };
    const list = byClient.get(a.clientId);
    if (list) list.push(dated);
    else byClient.set(a.clientId, [dated]);
  }
  for (const list of byClient.values()) list.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));

  const plansByClient = new Map<string, FollowUpPlan[]>();
  for (const p of input.plans) plansByClient.set(p.clientId, [...(plansByClient.get(p.clientId) ?? []), p]);

  const isDone = (a: Dated) => a.status === "completed" && a.date <= todayLocal;
  const isBooked = (a: Dated) => a.status === "confirmed" && a.date >= todayLocal;
  const isOpen = (a: Dated) => a.status === "confirmed" && a.date < todayLocal;
  const isCancelled = (a: Dated) => a.status === "cancelled" && !a.moved;
  const isConsult = (a: Dated) => a.serviceId !== null && consultationServiceIds.has(a.serviceId);

  const visits: VisitFact[] = [];
  const unjudged = new Set<string>();
  for (const [clientId, list] of byClient) {
    const lastDoneAt = list.filter(isDone).at(-1)?.at ?? -Infinity;
    for (const a of list) {
      if (isDone(a)) visits.push({ appointmentId: a.id, clientId, localDate: a.date, practitionerId: null, status: a.status });
      else if (isBooked(a) || (isOpen(a) && a.at > lastDoneAt)) unjudged.add(clientId);
    }
  }
  const histories = clientHistories(visits, todayLocal);
  const overdue = new Set(beyondUsualInterval({ histories, clientsWithFutureBooking: unjudged, todayLocal }).clientIds);

  const lists: FollowUpLists = { followUp: [], paused: [], finished: [] };
  for (const client of input.clients) {
    const appointments = byClient.get(client.id) ?? [];
    const done = appointments.filter(isDone);
    const open = appointments.filter(isOpen);
    const missed = appointments.filter((a) => a.status === "no_show");
    const cancelled = appointments.filter(isCancelled).sort((a, b) => a.cancelAt - b.cancelAt);
    const lastDone = done.at(-1) ?? null;
    const lastOpen = open.at(-1) ?? null;
    const lastMissed = missed.at(-1) ?? null;
    const lastCancelled = cancelled.at(-1) ?? null;
    const lastSeenAt = Math.max(lastDone?.at ?? -Infinity, lastOpen?.at ?? -Infinity);
    const next = appointments.find(isBooked) ?? null;
    const gap = histories.get(client.id)?.averageGapDays;
    const base = {
      clientId: client.id,
      name: client.displayName,
      lastVisitDate: lastDone?.date ?? null,
      usualGapDays: gap?.known ? gap.value : null,
      openVisitDate: lastOpen && lastOpen.at > (lastDone?.at ?? -Infinity) ? lastOpen.date : null,
      cancelledVisitDate: null,
      missedVisitDate: lastMissed && lastMissed.at > lastSeenAt ? lastMissed.date : null,
      contact: null,
      contactAppointmentId: null,
      contactVisitDate: null,
      nextVisitDate: next?.date ?? null,
      sourceAppointmentId: (lastDone ?? lastOpen ?? lastCancelled)?.id ?? null,
      stamp: `v${done.length}c${cancelled.length}`,
    };

    if (client.pausedAt !== null) {
      lists.paused.push({ ...base, reason: "paused", eventDate: localDateString(new Date(client.pausedAt), timezone) });
      continue;
    }
    if (next) continue;

    const isUnanswered = (c: Dated) => c.at > lastSeenAt && c.cancelAt > lastSeenAt && !missed.some((a) => a.at > c.at || bookedAfter(a, c.cancelAt));
    const unanswered = lastCancelled && isUnanswered(lastCancelled) ? lastCancelled : null;

    const plans = plansByClient.get(client.id) ?? [];
    const closedAt = plans.reduce<number | null>((latest, p) => {
      const at = p.closedAt === null ? NaN : Date.parse(p.closedAt);
      return Number.isFinite(at) && (latest === null || at > latest) ? at : latest;
    }, null);
    const closedDate = closedAt === null ? null : localDateString(new Date(closedAt), timezone);
    const seenDate = [base.lastVisitDate, base.openVisitDate].reduce<LocalDate | null>((m, d) => (d !== null && (m === null || d > m) ? d : m), null);
    if (plans.length > 0 && plans.every((p) => p.status === "closed") && closedDate !== null && (seenDate === null || seenDate <= closedDate) && !(unanswered && bookedAfter(unanswered, closedAt!))) {
      lists.finished.push({ ...base, reason: "finished", eventDate: closedDate });
      continue;
    }

    if (unanswered) {
      const clientsOwn = cancelled.filter((c) => (c.cancelledBy === null || c.cancelledBy === "client") && isUnanswered(c)).at(-1) ?? null;
      lists.followUp.push({
        ...base,
        reason: "cancelled",
        eventDate: localDateString(new Date(unanswered.cancelAt), timezone),
        cancelledVisitDate: unanswered.date,
        contact: clientsOwn && "unknown",
        contactAppointmentId: clientsOwn?.id ?? null,
        contactVisitDate: clientsOwn?.date ?? null,
        sourceAppointmentId: unanswered.id,
      });
      continue;
    }
    if (!lastDone && !lastOpen) continue;
    const onlyConsulted = lastDone !== null && base.openVisitDate === null && [...done, ...open].every(isConsult);
    const reason: FollowUpReason = onlyConsulted ? "consultation" : overdue.has(client.id) ? "overdue" : "no_next_visit";
    lists.followUp.push({ ...base, reason, eventDate: seenDate });
  }
  lists.followUp.sort(newestFirst);
  lists.paused.sort(newestFirst);
  lists.finished.sort(newestFirst);
  return lists;
}

export const LATER_DAYS = { two_weeks: 14, one_month: 30, three_months: 91 } as const;
export type LaterChoice = keyof typeof LATER_DAYS;
export function isLaterChoice(v: unknown): v is LaterChoice {
  return typeof v === "string" && Object.hasOwn(LATER_DAYS, v);
}

const KEY_PREFIX = "follow_up:";
const STAMP = /^v\d{1,6}c\d{1,6}$/;
export function isFollowUpStamp(v: unknown): v is string {
  return typeof v === "string" && STAMP.test(v);
}
export const followUpKey = (clientId: string): string => `${KEY_PREFIX}${clientId}`;
export const dismissToken = (stamp: string): string => `off.${stamp}`;
export const laterToken = (untilLocal: LocalDate, stamp: string): string => `later.${untilLocal}.${stamp}`;

export type Hidden = { until: LocalDate | null };

function hiddenBy(token: string, stamp: string, todayLocal: LocalDate): Hidden | null {
  if (token === dismissToken(stamp)) return { until: null };
  const m = /^later\.(\d{4}-\d{2}-\d{2})\.(.+)$/.exec(token);
  return m && m[2] === stamp && todayLocal < m[1]! ? { until: m[1]! } : null;
}

export function splitHidden(
  rows: readonly FollowUpRow[],
  stored: ReadonlyArray<StoredDismissal>,
  todayLocal: LocalDate,
): { shown: FollowUpRow[]; hidden: Array<FollowUpRow & { hidden: Hidden }>; spentKeys: string[] } {
  const tokens = new Map(stored.filter((d) => d.itemKey.startsWith(KEY_PREFIX)).map((d) => [d.itemKey, d.instanceToken]));
  const shown: FollowUpRow[] = [];
  const hidden: Array<FollowUpRow & { hidden: Hidden }> = [];
  for (const row of rows) {
    const key = followUpKey(row.clientId);
    const token = tokens.get(key);
    const h = token === undefined ? null : hiddenBy(token, row.stamp, todayLocal);
    if (h) {
      hidden.push({ ...row, hidden: h });
      tokens.delete(key);
    } else shown.push(row);
  }
  return { shown, hidden, spentKeys: [...tokens.keys()].sort() };
}
