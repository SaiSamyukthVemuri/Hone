import { localDateString } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { summarizeServiceValue } from "@/lib/finance/practice-money";

import type { Period } from "./period";
import { bucketOf, type RecordedPrice, type ServiceBook, type ServiceVisit, type VisitValue } from "./service-book";

type Embed<T> = T | readonly T[] | null | undefined;
export type VisitRow = {
  readonly id: string;
  readonly starts_at: string;
  readonly ends_at: string;
  readonly status: string;
  readonly duration_minutes: number | null;
  readonly client_id: string | null;
  readonly practitioner_id: string | null;
  readonly clients?: Embed<{ readonly name: string | null; readonly preferred_name: string | null }>;
  readonly service?: Embed<{ readonly name: string | null; readonly price_cents: number | null }>;
};

function one<T>(v: Embed<T>): T | null {
  return (Array.isArray(v) ? v[0] : (v as T | null | undefined)) ?? null;
}

function valueOf(service: { readonly price_cents: number | null } | null): VisitValue {
  if (!service) return { cents: null, reason: "no_service" };
  return service.price_cents === null ? { cents: null, reason: "no_list_price" } : { cents: service.price_cents, basis: "list_price" };
}

// Constraint: an unknown status refuses the whole book rather than leaving a visit out of every total.
export function buildServiceBook(input: {
  period: Period;
  now: Date;
  timezone: string;
  rows: readonly VisitRow[];
  practitionerNames: Readonly<Record<string, string>>;
  recorded: ReadonlyMap<string, RecordedPrice>;
}): ServiceBook | null {
  const visits: ServiceVisit[] = [];
  for (const r of input.rows) {
    const bucket = bucketOf(r.status, r.ends_at, input.now);
    if (!bucket) return null;
    const date = localDateString(new Date(r.starts_at), input.timezone);
    if (date < input.period.start || date > input.period.end) continue;
    const client = one(r.clients);
    const service = one(r.service);
    const value = valueOf(service);
    const counted = summarizeServiceValue([{ status: r.status, price_cents: value.cents }]);
    visits.push({
      id: r.id, date, startsAt: r.starts_at, minutes: r.duration_minutes, bucket,
      clientId: r.client_id, client: (client && clientDisplayName(client)) || "Client",
      practitionerId: r.practitioner_id, practitioner: r.practitioner_id ? input.practitionerNames[r.practitioner_id] ?? "Practitioner" : "Unassigned",
      service: service?.name?.trim() || null, value,
      counted: { bookedCents: counted.bookedValueCents ?? 0, completedCents: counted.completedValueCents ?? 0 },
      recorded: input.recorded.get(r.id) ?? null,
    });
  }
  visits.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || (a.id < b.id ? -1 : 1));
  return { start: input.period.start, end: input.period.end, today: localDateString(input.now, input.timezone), visits };
}
