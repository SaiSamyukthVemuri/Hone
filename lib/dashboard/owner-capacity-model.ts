export type Fact<T> =
  | { readonly known: true; readonly value: T }
  | { readonly known: false; readonly reason: string };

export function known<T>(value: T): Fact<T> {
  return { known: true, value };
}

export function unknown<T>(reason: string): Fact<T> {
  return { known: false, reason };
}

export type ServiceClassification = "consultation" | "treatment" | "unknown";

export type BriefingAppointment = {
  id: string;
  clientId: string;
  startsAt: string;
  endsAt: string;
  status: string;
  serviceClass: ServiceClassification;
};

const ACTIVE_STATUSES = new Set(["confirmed", "completed"]);

export function isActiveBooking(a: Pick<BriefingAppointment, "status">): boolean {
  return ACTIVE_STATUSES.has(a.status);
}

export type FutureTreatment = {
  readonly countByClient: ReadonlyMap<string, number>;
  readonly minutes: number;
  readonly unclassifiedClientIds: ReadonlySet<string>;
};

export function summarizeFutureTreatment(
  upcoming: ReadonlyArray<BriefingAppointment>,
): FutureTreatment {
  const countByClient = new Map<string, number>();
  const unclassifiedClientIds = new Set<string>();
  let minutes = 0;
  for (const a of upcoming) {
    if (!isActiveBooking(a)) continue;
    if (a.serviceClass === "unknown") {
      unclassifiedClientIds.add(a.clientId);
      continue;
    }
    if (a.serviceClass === "consultation") continue;
    countByClient.set(a.clientId, (countByClient.get(a.clientId) ?? 0) + 1);
    const span = new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime();
    if (Number.isFinite(span) && span > 0) minutes += span / 60_000;
  }
  return { countByClient, minutes, unclassifiedClientIds };
}

export type BookingDepth = {
  zero: number;
  oneOrMore: number;
  twoOrMore: number;
  threeOrMore: number;
};

export function summarizeBookingDepth(
  activeClientIds: ReadonlySet<string>,
  futureTreatmentCountByClient: ReadonlyMap<string, number>,
): BookingDepth {
  const depth: BookingDepth = { zero: 0, oneOrMore: 0, twoOrMore: 0, threeOrMore: 0 };
  for (const id of activeClientIds) {
    const n = futureTreatmentCountByClient.get(id) ?? 0;
    if (n === 0) depth.zero += 1;
    if (n >= 1) depth.oneOrMore += 1;
    if (n >= 2) depth.twoOrMore += 1;
    if (n >= 3) depth.threeOrMore += 1;
  }
  return depth;
}

export type PlanEvidence = "open" | "none" | "unknown";

export type ClientSnapshot = {
  clientId: string;
  name: string;
  planEvidence: PlanEvidence;
  bookingsComplete: boolean;
  bookings: ReadonlyArray<BriefingAppointment>;
};

export type RebookingClient = {
  readonly clientId: string;
  readonly name: string;
};

export type SnapshotSummary = {
  readonly activeTreatmentClientIds: ReadonlySet<string>;
  readonly rebookingWorklist: ReadonlyArray<RebookingClient>;
  readonly planEvidenceComplete: boolean;
  readonly treatmentCountByClient: ReadonlyMap<string, number>;
  readonly treatmentMinutes: number;
  readonly unclassifiedClientIds: ReadonlySet<string>;
  readonly incompleteBookingClientIds: ReadonlySet<string>;
};

export function summarizeSnapshot(
  clients: ReadonlyArray<ClientSnapshot>,
): SnapshotSummary {
  const treatment = summarizeFutureTreatment(clients.flatMap((c) => [...c.bookings]));
  return {
    activeTreatmentClientIds: new Set(
      clients.filter((c) => c.planEvidence === "open").map((c) => c.clientId),
    ),
    planEvidenceComplete: clients.every((c) => c.planEvidence !== "unknown"),
    rebookingWorklist: clients
      // EXACTLY the predicate summarizeBookingDepth uses for its zero band: an
      // open plan, and no future TREATMENT booking. A consultation is not
      // treatment, so a client holding only one stays on the list — they are
      // precisely who an owner still needs to book.
      .filter(
        (c) =>
          c.planEvidence === "open" &&
          (treatment.countByClient.get(c.clientId) ?? 0) === 0,
      )
      .map((c) => ({ clientId: c.clientId, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.clientId.localeCompare(b.clientId)),
    treatmentCountByClient: treatment.countByClient,
    treatmentMinutes: treatment.minutes,
    unclassifiedClientIds: treatment.unclassifiedClientIds,
    incompleteBookingClientIds: new Set(
      clients.filter((c) => !c.bookingsComplete).map((c) => c.clientId),
    ),
  };
}

export const ACTIVE_TREATMENT_BASIS =
  "A client with an open treatment plan (on the client's Notes tab). Hone records no other explicit statement that someone is in a course of treatment, and a client record on its own is not one.";
