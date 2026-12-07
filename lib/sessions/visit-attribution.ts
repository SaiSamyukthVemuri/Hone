import { summarizeTreatmentTime, type TreatmentTimeBlock } from "@/lib/sessions/treatment-time-summary";

export type VisitSession = {
  id: string;
  practitionerId: string;
  appointmentId: string | null;
  blocks: ReadonlyArray<TreatmentTimeBlock>;
};

export type PractitionerContribution = {
  practitionerId: string;
  sessionIds: string[];
  areaCount: number;
  recordedMinutes: number | null;
  incomplete: boolean;
};

export type VisitAttribution = {
  practitioners: PractitionerContribution[];
  summedMinutes: number | null;
  recordedSpanMinutes: number | null;
  concurrentRecorded: boolean;
  hasUnknown: boolean;
  excludedSessionCount: number;
};

type Interval = [start: number, end: number, practitionerId: string];

export function attributeVisit(
  appointmentId: string,
  sessions: ReadonlyArray<VisitSession>,
): VisitAttribution {
  const byPractitioner = new Map<string, PractitionerContribution>();
  const intervals: Interval[] = [];
  let excluded = 0;
  let allLiveBlocksTimed = true;
  let anyLive = false;

  for (const s of sessions) {
    if (s.appointmentId !== appointmentId) {
      excluded += 1;
      continue;
    }
    const sum = summarizeTreatmentTime(s.blocks);
    const c = byPractitioner.get(s.practitionerId) ?? {
      practitionerId: s.practitionerId,
      sessionIds: [],
      areaCount: 0,
      recordedMinutes: null,
      incomplete: false,
    };
    c.sessionIds.push(s.id);
    c.areaCount += sum.areaCount;
    if (sum.areasWithMinutes < sum.areaCount) c.incomplete = true;
    if (sum.areasWithMinutes > 0) c.recordedMinutes = (c.recordedMinutes ?? 0) + sum.recordedMinutes;
    byPractitioner.set(s.practitionerId, c);

    for (const b of s.blocks) {
      if (b.deleted_at != null) continue;
      anyLive = true;
      const st = b.started_at ? Date.parse(b.started_at) : NaN;
      const en = b.ended_at ? Date.parse(b.ended_at) : NaN;
      if (Number.isFinite(st) && Number.isFinite(en) && en > st) intervals.push([st, en, s.practitionerId]);
      else allLiveBlocksTimed = false;
    }
  }

  const practitioners = [...byPractitioner.values()];
  const known = practitioners.filter((p) => p.recordedMinutes !== null);
  const summedMinutes = known.length ? known.reduce((n, p) => n + (p.recordedMinutes as number), 0) : null;

  intervals.sort((a, b) => a[0] - b[0]);
  let concurrent = false;
  let covered = 0;
  let curEnd = -Infinity;
  let curOwner = "";
  for (const [st, en, who] of intervals) {
    if (st < curEnd && who !== curOwner) concurrent = true;
    if (st >= curEnd) {
      covered += en - st;
      curEnd = en;
      curOwner = who;
    } else if (en > curEnd) {
      covered += en - curEnd;
      curEnd = en;
      curOwner = who;
    }
  }

  return {
    practitioners,
    summedMinutes,
    recordedSpanMinutes: anyLive && allLiveBlocksTimed ? Math.round(covered / 60_000) : null,
    concurrentRecorded: concurrent,
    hasUnknown: practitioners.some((p) => p.recordedMinutes === null || p.incomplete),
    excludedSessionCount: excluded,
  };
}
