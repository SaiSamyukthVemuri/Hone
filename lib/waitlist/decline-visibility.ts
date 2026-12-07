import type { FollowUpList, FollowUpRow } from "@/lib/waitlist/followups-owner";
import { OUTCOME_DECLINED_LABEL, OUTCOME_EXPIRED_LABEL, OUTCOME_RELEASED_LABEL } from "@/lib/waitlist/invitation-history";

export const DECLINED_VIEW = "declined";
export const DECLINED_SHOW_MAX = 50;
export const DECLINED_PAGE_PARAM = "dpage";
export const DECLINE_READ_PAGE = 1000;

export type DeclineInvitationRow = { id: string; entry_id: string; declined_at: string };

export type DeclineRecords = { kind: "unknown" } | { kind: "ok"; rows: DeclineInvitationRow[] };

export type EntryFacts = { name: string; status: string; joinedAt?: string | null };

export type DeclinedPerson = {
  entryId: string;
  invitationId: string;
  declinedAt: string;
  name: string | null;
  entryStatus: string | null;
};

const readable = (v: unknown): v is string => typeof v === "string" && Number.isFinite(new Date(v).getTime());

export function latestDeclinePerPerson(rows: ReadonlyArray<Record<string, unknown>>): DeclineInvitationRow[] {
  const best = new Map<string, DeclineInvitationRow>();
  for (const r of rows) {
    if (typeof r.id !== "string" || typeof r.entry_id !== "string" || !readable(r.declined_at)) continue;
    const cur = best.get(r.entry_id);
    const at = new Date(r.declined_at).getTime();
    if (!cur || at > new Date(cur.declined_at).getTime() || (at === new Date(cur.declined_at).getTime() && r.id > cur.id)) {
      best.set(r.entry_id, { id: r.id, entry_id: r.entry_id, declined_at: r.declined_at });
    }
  }
  return [...best.values()].sort((a, b) => {
    const d = new Date(b.declined_at).getTime() - new Date(a.declined_at).getTime();
    return d !== 0 ? d : a.entry_id < b.entry_id ? -1 : a.entry_id > b.entry_id ? 1 : 0;
  });
}

export function declinedCount(records: DeclineRecords): number | null {
  return records.kind === "ok" ? latestDeclinePerPerson(records.rows).length : null;
}

export function declinedPeople(records: DeclineRecords, entries: ReadonlyMap<string, EntryFacts> | null): DeclinedPerson[] {
  if (records.kind !== "ok") return [];
  return latestDeclinePerPerson(records.rows).map((r) => {
    const e = entries?.get(r.entry_id);
    return { entryId: r.entry_id, invitationId: r.id, declinedAt: r.declined_at, name: e ? e.name : null, entryStatus: e ? e.status : null };
  });
}

export function declinedAtLabel(iso: string, timeZone: string | null | undefined): string {
  const zone = timeZone?.trim() || "UTC";
  const fmt = (z: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone: z, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
  try {
    return fmt(zone);
  } catch {
    return fmt("UTC");
  }
}

export type DeclineAnswers =
  | { kind: "not_collected" }
  | { kind: "unreadable" }
  | { kind: "none_on_record" }
  /** The follow-up list was cut at its cap and this person's row is not in it: their answers may exist, so "none on record" would be a guess. */
  | { kind: "may_be_missing" }
  | { kind: "erased"; at: string | null }
  | { kind: "answers"; why: string; better: string };

export function answersFor(
  invitationId: string,
  answersOn: boolean,
  followUps: FollowUpList | null,
  scoped?: ReadonlyMap<string, FollowUpList>,
): DeclineAnswers {
  if (!answersOn) return { kind: "not_collected" };
  const isThis = (r: FollowUpRow) => r.kind === "decline" && r.invitationId === invitationId;
  const fromRow = (f: FollowUpRow): DeclineAnswers => {
    if (f.answersErasedAt) return { kind: "erased", at: f.answersErasedAt };
    if (f.whyNotWork === null && f.betterTimes === null) return { kind: "none_on_record" };
    return { kind: "answers", why: f.whyNotWork ?? "", better: f.betterTimes ?? "" };
  };
  const pageRow = followUps !== null && followUps.kind === "ok" ? followUps.rows.find(isThis) : undefined;
  if (pageRow) return fromRow(pageRow);
  const own = scoped?.get(invitationId);
  if (own !== undefined) {
    if (own.kind !== "ok") return { kind: "unreadable" };
    const f = own.rows.find(isThis);
    return f ? fromRow(f) : { kind: "none_on_record" };
  }
  if (followUps === null || followUps.kind !== "ok") return { kind: "unreadable" };
  return followUps.capped === true ? { kind: "may_be_missing" } : { kind: "none_on_record" };
}

export function answerStateText(a: Exclude<DeclineAnswers, { kind: "answers" }>): string | null {
  switch (a.kind) {
    case "not_collected":
    case "none_on_record":
      return "Answer not collected";
    case "unreadable":
      return "We couldn’t load their answers just now.";
    case "may_be_missing":
      return "Their answers may not be shown: the list is long.";
    case "erased":
      return "Answer erased";
    default:
      return null;
  }
}

export const DECLINE_OUTCOME_NOTE = `These people declined the times offered (“${OUTCOME_DECLINED_LABEL}”). That is different from an invitation that ended as “${OUTCOME_EXPIRED_LABEL}” and from one shown as “${OUTCOME_RELEASED_LABEL}”. Neither of those appears here.`;

export type DeclinedPageWindow = { page: number; pageCount: number; from: number; to: number };

export function declinedPageWindow(total: number, requested: unknown): DeclinedPageWindow {
  const pageCount = Math.max(1, Math.ceil(total / DECLINED_SHOW_MAX));
  const n = typeof requested === "string" ? Number.parseInt(requested, 10) : Number.NaN;
  const page = Number.isFinite(n) && n >= 1 ? Math.min(n, pageCount) : 1;
  const from = (page - 1) * DECLINED_SHOW_MAX;
  return { page, pageCount, from, to: Math.min(total, from + DECLINED_SHOW_MAX) };
}

export function declinedPageHref(base: string, page: number): string {
  return page <= 1 ? `${base}?view=${DECLINED_VIEW}` : `${base}?view=${DECLINED_VIEW}&${DECLINED_PAGE_PARAM}=${page}`;
}

export function declinedSummaryText(count: number | null): string {
  if (count === null) return "People who declined: we couldn’t count them just now.";
  return count === 1 ? "1 person has declined." : `${count} people have declined.`;
}
