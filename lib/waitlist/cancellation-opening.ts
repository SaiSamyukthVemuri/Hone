import { localDateString } from "@/lib/booking/tz";
import { matchSlot, type DayPreference, type MatchCandidate } from "@/lib/waitlist/slot-match";

export type FreedTime = {
  appointmentId: string;
  practitionerId: string | null;
  practitionerName: string | null;
  startsAt: string;
  endsAt: string;
};

export type OfferedStart = { start: string; end: string };

export type ConsultationInOpening = {
  id: string;
  name: string;
  modality: string | null;
  minutes: number;
  starts: OfferedStart[];
};

export type InvitedStatus = "invited" | "invitation_ran_out" | "invitation_used";

export type WaitlistPerson = {
  entryId: string;
  name: string;
  joinedAt: string | null;
  status: "waiting" | "claimed" | InvitedStatus;
  dayPreference: DayPreference | null;
  needsReview: boolean;
};

export type NoTimeReason = "no_service" | "too_short" | "beyond_range" | "not_offered" | "taken_or_closed";

export type NotFitReason = "day_not_preferred" | "needs_review" | "no_time";

export type PersonRef = { entryId: string; name: string };

export type FittingPerson = PersonRef & { joinedAt: string | null; dayPreference: DayPreference | null };

export type CancellationOpening = {
  freed: FreedTime;
  date: string;
  minutes: number;
  services: ConsultationInOpening[];
  service: ConsultationInOpening | null;
  noTime: NoTimeReason | null;
  waiting: number;
  fits: FittingPerson[];
  notFit: Array<{ reason: NotFitReason; people: PersonRef[] }>;
  invited: PersonRef[];
  ranOut: PersonRef[];
  used: PersonRef[];
};

const NOT_FIT_ORDER: readonly NotFitReason[] = ["day_not_preferred", "needs_review", "no_time"];

export function freedMinutes(freed: Pick<FreedTime, "startsAt" | "endsAt">): number {
  return Math.round((Date.parse(freed.endsAt) - Date.parse(freed.startsAt)) / 60_000);
}

export function startsUsingFreedTime(freed: Pick<FreedTime, "startsAt" | "endsAt">, slots: readonly OfferedStart[]): OfferedStart[] {
  const from = Date.parse(freed.startsAt);
  const to = Date.parse(freed.endsAt);
  return slots
    .filter((s) => Date.parse(s.start) < to && Date.parse(s.end) > from)
    .map(({ start, end }) => ({ start, end }));
}

function noTimeReason(services: readonly ConsultationInOpening[], minutes: number, beyondRange: boolean, timeIsOpen: boolean): NoTimeReason {
  if (services.length === 0) return "no_service";
  if (beyondRange) return "beyond_range";
  if (services.every((s) => s.minutes > minutes)) return "too_short";
  return timeIsOpen ? "not_offered" : "taken_or_closed";
}

export function buildCancellationOpening(input: {
  freed: FreedTime;
  timeZone: string;
  services: readonly ConsultationInOpening[];
  beyondRange: boolean;
  timeIsOpen: boolean;
  people: readonly WaitlistPerson[];
}): CancellationOpening {
  const { freed, timeZone, people } = input;
  const services = [...input.services];
  const minutes = freedMinutes(freed);
  const service = services.find((s) => s.starts.length > 0) ?? null;
  const first = service?.starts[0];
  const names = new Map(people.map((p) => [p.entryId, p.name]));
  const ref = (entryId: string): PersonRef => ({ entryId, name: names.get(entryId) ?? "" });

  const waiting = people.filter((p) => p.status === "waiting" || p.status === "claimed");
  const holding = (status: InvitedStatus) => people.filter((p) => p.status === status).map((p) => ref(p.entryId));
  const excluded = new Map<NotFitReason, PersonRef[]>();
  const exclude = (reason: NotFitReason, entryId: string) => excluded.set(reason, [...(excluded.get(reason) ?? []), ref(entryId)]);

  let fits: FittingPerson[] = [];
  if (!service || !first) {
    for (const p of waiting) exclude("no_time", p.entryId);
  } else {
    const reviewable = waiting.filter((p) => !p.needsReview);
    for (const p of waiting) if (p.needsReview) exclude("needs_review", p.entryId);
    const candidates: MatchCandidate[] = reviewable.map((p) => ({
      entryId: p.entryId,
      joinedAt: p.joinedAt,
      dayPreference: p.dayPreference,
      practitionerId: null,
      minimumMinutes: service.minutes,
    }));
    // Constraint: the booking engine already applied hours, buffers and busy time to this start.
    const match = matchSlot(
      {
        practitionerId: freed.practitionerId ?? "studio",
        startsAt: first.start,
        durationMinutes: service.minutes,
        timeZone,
        bufferMinutes: 0,
        closesAt: first.end,
        busy: [],
      },
      candidates,
    );
    if (match.ok) {
      fits = match.eligible.map((c) => ({ ...ref(c.entryId), joinedAt: c.joinedAt, dayPreference: c.dayPreference }));
      for (const x of match.excluded) exclude(x.reason === "day_not_preferred" ? "day_not_preferred" : "no_time", x.entryId);
    } else {
      for (const p of reviewable) exclude("no_time", p.entryId);
    }
  }

  return {
    freed,
    date: localDateString(new Date(freed.startsAt), timeZone),
    minutes,
    services,
    service,
    noTime: service ? null : noTimeReason(services, minutes, input.beyondRange, input.timeIsOpen),
    waiting: waiting.length,
    fits,
    notFit: NOT_FIT_ORDER.flatMap((reason) => {
      const list = excluded.get(reason);
      return list ? [{ reason, people: list }] : [];
    }),
    invited: holding("invited"),
    ranOut: holding("invitation_ran_out"),
    used: holding("invitation_used"),
  };
}
