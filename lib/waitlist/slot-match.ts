export type DayPreference = "weekdays" | "weekends" | "both";

export type OpenedSlot = {
  practitionerId: string;
  startsAt: string;
  durationMinutes: number;
  timeZone: string;
  bufferMinutes: number;
  closesAt: string;
  busy: ReadonlyArray<{ start: number; end: number }>;
};

export type MatchCandidate = {
  entryId: string;
  joinedAt: string | null;
  dayPreference: DayPreference | null;
  practitionerId: string | null;
  minimumMinutes: number | null;
};

export type ExclusionReason = "other_practitioner" | "slot_too_short" | "buffer_does_not_fit" | "day_not_preferred";

export type SlotMatch =
  | { ok: true; eligible: MatchCandidate[]; excluded: Array<{ entryId: string; reason: ExclusionReason }> }
  | { ok: false; reason: "invalid_slot" };

const instantMs = (iso: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso)) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

function studioWeekendDay(startsAt: string, timeZone: string): boolean | null {
  const t = instantMs(startsAt);
  if (t === null) return null;
  try {
    const day = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone }).format(new Date(t));
    if (day === "Sat" || day === "Sun") return true;
    if (day === "Mon" || day === "Tue" || day === "Wed" || day === "Thu" || day === "Fri") return false;
    return null;
  } catch {
    return null;
  }
}

const joinedMs = (c: MatchCandidate): number => {
  const t = c.joinedAt === null ? Number.NaN : Date.parse(c.joinedAt);
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
};

export function matchSlot(slot: OpenedSlot, candidates: readonly MatchCandidate[]): SlotMatch {
  const weekend = studioWeekendDay(slot.startsAt, slot.timeZone);
  const startMs = instantMs(slot.startsAt);
  const closeMs = instantMs(slot.closesAt);
  if (
    weekend === null ||
    startMs === null ||
    closeMs === null ||
    closeMs <= startMs ||
    !Number.isFinite(slot.durationMinutes) ||
    slot.durationMinutes <= 0 ||
    !Number.isFinite(slot.bufferMinutes) ||
    slot.busy.some((b) => !Number.isFinite(b.start) || !Number.isFinite(b.end)) ||
    slot.practitionerId === ""
  ) {
    return { ok: false, reason: "invalid_slot" };
  }
  const bufferMs = Math.max(0, slot.bufferMinutes) * 60_000;
  const fits = (minutes: number): boolean => {
    const endMs = startMs + minutes * 60_000;
    if (endMs > closeMs) return false;
    return !slot.busy.some((b) => startMs < b.end && endMs + bufferMs > b.start);
  };
  const eligible: MatchCandidate[] = [];
  const excluded: Array<{ entryId: string; reason: ExclusionReason }> = [];
  for (const c of candidates) {
    if (c.practitionerId !== null && c.practitionerId !== slot.practitionerId) excluded.push({ entryId: c.entryId, reason: "other_practitioner" });
    else if (c.minimumMinutes !== null && slot.durationMinutes < c.minimumMinutes) excluded.push({ entryId: c.entryId, reason: "slot_too_short" });
    else if (!fits(c.minimumMinutes ?? slot.durationMinutes)) excluded.push({ entryId: c.entryId, reason: "buffer_does_not_fit" });
    else if ((c.dayPreference === "weekdays" && weekend) || (c.dayPreference === "weekends" && !weekend)) excluded.push({ entryId: c.entryId, reason: "day_not_preferred" });
    else eligible.push(c);
  }
  eligible.sort((a, b) => joinedMs(a) - joinedMs(b) || (a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0));
  return { ok: true, eligible, excluded };
}
