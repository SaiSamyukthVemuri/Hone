export type InvitationFacts = {
  invitationId: string;
  issuedAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  expiredAt: string | null;
  releasedAt: string | null;
  declinedAt: string | null;
};

export type InvitationHistory = { kind: "unknown" } | { kind: "ok"; byEntry: ReadonlyMap<string, InvitationFacts[]> };

const iso = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(new Date(v).getTime()) ? v : null);

export function historyFromRows(rows: ReadonlyArray<Record<string, unknown>>): Map<string, InvitationFacts[]> {
  const byEntry = new Map<string, InvitationFacts[]>();
  for (const r of rows) {
    const issuedAt = iso(r.issued_at);
    const expiresAt = iso(r.expires_at);
    if (typeof r.id !== "string" || typeof r.entry_id !== "string" || !issuedAt || !expiresAt) continue;
    const f: InvitationFacts = {
      invitationId: r.id,
      issuedAt,
      expiresAt,
      redeemedAt: iso(r.redeemed_at),
      expiredAt: iso(r.expired_at),
      releasedAt: iso(r.released_at),
      declinedAt: iso(r.declined_at),
    };
    const list = byEntry.get(r.entry_id) ?? [];
    list.push(f);
    byEntry.set(r.entry_id, list);
  }
  for (const list of byEntry.values()) list.sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : a.issuedAt > b.issuedAt ? -1 : 0));
  return byEntry;
}

export type InvitationOutcome = "booked_link_used" | "declined" | "expired" | "released" | "open" | "deadline_passed_unrecorded";

export function outcomeOf(f: InvitationFacts, nowMs: number): InvitationOutcome {
  if (f.declinedAt) return "declined";
  if (f.redeemedAt) return "booked_link_used";
  if (f.expiredAt) return "expired";
  if (f.releasedAt) return "released";
  return new Date(f.expiresAt).getTime() > nowMs ? "open" : "deadline_passed_unrecorded";
}

export const OUTCOME_DECLINED_LABEL = "Declined";
export const OUTCOME_EXPIRED_LABEL = "No response";
export const OUTCOME_RELEASED_LABEL = "Released without a recorded reason";

const OUTCOME_LABEL: Record<InvitationOutcome, string> = {
  booked_link_used: "Link used",
  declined: OUTCOME_DECLINED_LABEL,
  expired: OUTCOME_EXPIRED_LABEL,
  released: OUTCOME_RELEASED_LABEL,
  open: "Open",
  deadline_passed_unrecorded: OUTCOME_EXPIRED_LABEL,
};

function invitationDateFormatter(timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  } catch {
    return null;
  }
}

export function createInvitationDescriber(timeZone: string, nowMs: number) {
  let formatter: Intl.DateTimeFormat | null | undefined;

  function when(iso: string): string {
    if (formatter === undefined) formatter = invitationDateFormatter(timeZone);
    try {
      return formatter?.format(new Date(iso)) ?? iso;
    } catch {
      return iso;
    }
  }

  return (f: InvitationFacts) => {
    const o = outcomeOf(f, nowMs);
    const facts: Array<{ label: string; value: string }> = [
      { label: "Invited", value: when(f.issuedAt) },
      { label: "Deadline", value: when(f.expiresAt) },
    ];
    if (f.expiredAt) facts.push({ label: "Expiry recorded at", value: when(f.expiredAt) });
    if (f.releasedAt) facts.push({ label: "Released at", value: when(f.releasedAt) });
    if (f.declinedAt) facts.push({ label: "Declined at", value: when(f.declinedAt) });
    if (f.redeemedAt) facts.push({ label: "Link used at", value: when(f.redeemedAt) });
    return { outcome: OUTCOME_LABEL[o], facts };
  };
}

export function describeInvitation(f: InvitationFacts, timeZone: string, nowMs: number): { outcome: string; facts: Array<{ label: string; value: string }> } {
  return createInvitationDescriber(timeZone, nowMs)(f);
}
