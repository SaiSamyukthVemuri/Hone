export type VisitTime = { id: string; startsAt: string; endsAt: string; practitioner: string };

// Constraint: a visit's place is its time. No status, payment or chart may ever take part here.
export function dayOrder(visits: readonly VisitTime[]): string[] {
  return [...visits].sort(earlierFirst).map((visit) => visit.id);
}

function earlierFirst(a: VisitTime, b: VisitTime): number {
  return Date.parse(a.startsAt) - Date.parse(b.startsAt)
    || Date.parse(a.endsAt) - Date.parse(b.endsAt)
    || a.practitioner.localeCompare(b.practitioner, "en")
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
