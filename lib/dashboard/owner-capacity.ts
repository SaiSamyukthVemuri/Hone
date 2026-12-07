import type { SupabaseClient } from "@supabase/supabase-js";

import { isConsultationService } from "@/lib/booking/consultation";
import { todayInTz } from "@/lib/booking/tz";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import {
  ACTIVE_TREATMENT_BASIS,
  known,
  summarizeBookingDepth,
  summarizeSnapshot,
  unknown,
  type BookingDepth,
  type BriefingAppointment,
  type ClientSnapshot,
  type Fact,
  type RebookingClient,
  type PlanEvidence,
  type ServiceClassification,
} from "./owner-capacity-model";

const API_PAGE_SIZE = 1_000;

export type OwnerCapacityBriefing = {
  timezone: string;
  todayLocal: string;
  generatedAt: string;

  clients: {
    totalRecords: Fact<number>;
    activeTreatment: Fact<number>;
    activeTreatmentWithoutFutureBooking: Fact<number>;
    activeTreatmentBasis: string;
  };

  rebookingWorklist: Fact<ReadonlyArray<RebookingClient>>;

  depth: Fact<BookingDepth>;
  futureTreatmentMinutes: Fact<number>;
};

type ServiceEmbed = { modality: string | null; name: string } | null;

type BookingRow = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  service: ServiceEmbed | ServiceEmbed[];
};

type CountEmbed = ReadonlyArray<{ count: number }>;

type ClientRow = {
  id: string;
  name: string;
  plan_count: CountEmbed;
  bookings: BookingRow[];
  booking_count: CountEmbed;
};

const CAPACITY_SELECT = `
  id,
  name,
  plan_count:treatment_plans(count),
  bookings:appointments(id, starts_at, ends_at, status, service:services(modality, name)),
  booking_count:appointments(count)
`;

const BOOKED_STATUSES = ["confirmed", "completed"] as const;

function classifyService(row: BookingRow): ServiceClassification {
  const service = Array.isArray(row.service) ? (row.service[0] ?? null) : row.service;
  if (!service) return "unknown";
  return isConsultationService(service) ? "consultation" : "treatment";
}

function toBriefingAppointment(row: BookingRow, clientId: string): BriefingAppointment {
  return {
    id: row.id,
    clientId,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    serviceClass: classifyService(row),
  };
}

function embeddedCount(embed: CountEmbed | null | undefined): number | null {
  const n = embed?.[0]?.count;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

function planEvidenceOf(embed: CountEmbed | null | undefined): PlanEvidence {
  const n = embeddedCount(embed);
  if (n === null) return "unknown";
  return n > 0 ? "open" : "none";
}

type Snapshot = {
  clients: ClientSnapshot[];
  totalClients: number | null;
  rootTruncated: boolean;
};

async function readSnapshot(
  supabase: SupabaseClient,
  studioId: string,
  nowIso: string,
): Promise<Snapshot> {
  const { data, error, count } = await supabase
    .from("clients")
    .select(CAPACITY_SELECT, { count: "exact" })
    .eq("studio_id", studioId)
    .is("archived_at", null)
    // Both plan aliases are filtered identically, or the count would answer a
    // different question from the one being asked.
    .eq("plan_count.status", "active")
    .eq("plan_count.studio_id", studioId)
    // ...and so are both booking aliases, or the per-client comparison below
    // would compare two different populations and see phantom truncation.
    .in("bookings.status", [...BOOKED_STATUSES])
    .gte("bookings.starts_at", nowIso)
    .eq("bookings.studio_id", studioId)
    .in("booking_count.status", [...BOOKED_STATUSES])
    .gte("booking_count.starts_at", nowIso)
    .eq("booking_count.studio_id", studioId)
    .order("id")
    .range(0, API_PAGE_SIZE - 1);

  if (error) {
    throw new Error(`owner_capacity_read_failed:capacity_snapshot:${error?.code ?? "unknown"}`);
  }

  const rows = (data ?? []) as unknown as ClientRow[];
  const totalClients = typeof count === "number" ? count : null;
  const clients: ClientSnapshot[] = rows.map((row) => {
    const bookings = row.bookings ?? [];
    const trueBookings = embeddedCount(row.booking_count);
    return {
      clientId: row.id,
      name: row.name,
      planEvidence: planEvidenceOf(row.plan_count),
      bookingsComplete: trueBookings !== null && bookings.length === trueBookings,
      bookings: bookings.map((b) => toBriefingAppointment(b, row.id)),
    };
  });

  return {
    clients,
    totalClients,
    rootTruncated: totalClients === null || rows.length !== totalClients,
  };
}

function notEnumerable(what: string): string {
  return `This studio's ${what} could not be listed in a single read (one request returns at most ${API_PAGE_SIZE.toLocaleString()} rows), so this briefing does not report a partial figure.`;
}

const UNCLASSIFIABLE_BOOKING =
  "A future appointment has no service on record, so whether it is treatment or a consultation cannot be established; this briefing does not guess.";

const PLAN_EVIDENCE_UNREADABLE =
  "The open-plan evidence for at least one current client could not be read, so the active-treatment population cannot be proven complete. A count over the clients that did answer would be lower than the truth, so none is reported.";

const CLIPPED_BOOKINGS =
  "One client has more future appointments than a single read can return, so the bookings behind this figure are not all in hand.";

export async function getOwnerCapacityBriefing(
  studio: Studio,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<OwnerCapacityBriefing> {
  const supabase = supabaseClient ?? (await createClient());
  const tz = studio.timezone;
  const nowIso = new Date().toISOString();

  const snapshot = await readSnapshot(supabase, studio.id, nowIso);
  const summary = summarizeSnapshot(snapshot.clients);

  const totalRecords: Fact<number> =
    snapshot.totalClients !== null
      ? known(snapshot.totalClients)
      : unknown(notEnumerable("client records"));

  const rootReason = notEnumerable("client records");

  const activeIds = summary.activeTreatmentClientIds;
  const activeTreatment: Fact<number> = snapshot.rootTruncated
    ? unknown(rootReason)
    : !summary.planEvidenceComplete
      ? unknown(PLAN_EVIDENCE_UNREADABLE)
      : activeIds.size === 0
        ? unknown(
            "No open treatment plan for a current client is on file, so who is in active treatment cannot be established. It is not zero.",
          )
        : known(activeIds.size);

  const anyUnclassifiable = summary.unclassifiedClientIds.size > 0;
  const anyClipped = summary.incompleteBookingClientIds.size > 0;
  const contaminatedInActive = (ids: ReadonlySet<string>) =>
    [...ids].some((id) => activeIds.has(id));

  const futureTreatmentMinutes: Fact<number> = snapshot.rootTruncated
    ? unknown(rootReason)
    : anyUnclassifiable
      ? unknown(UNCLASSIFIABLE_BOOKING)
      : anyClipped
        ? unknown(CLIPPED_BOOKINGS)
        : known(Math.round(summary.treatmentMinutes));

  const depth: Fact<BookingDepth> = !activeTreatment.known
    ? unknown(activeTreatment.reason)
    : contaminatedInActive(summary.unclassifiedClientIds)
      ? unknown(UNCLASSIFIABLE_BOOKING)
      : contaminatedInActive(summary.incompleteBookingClientIds)
        ? unknown(CLIPPED_BOOKINGS)
        : known(summarizeBookingDepth(activeIds, summary.treatmentCountByClient));

  const rebookingWorklist: Fact<ReadonlyArray<RebookingClient>> = depth.known
    ? known(summary.rebookingWorklist)
    : unknown(depth.reason);

  const activeTreatmentWithoutFutureBooking: Fact<number> = rebookingWorklist.known
    ? known(rebookingWorklist.value.length)
    : unknown(rebookingWorklist.reason);

  return {
    timezone: tz,
    todayLocal: todayInTz(tz),
    generatedAt: nowIso,
    clients: {
      totalRecords,
      activeTreatment,
      activeTreatmentWithoutFutureBooking,
      activeTreatmentBasis: ACTIVE_TREATMENT_BASIS,
    },
    rebookingWorklist,
    depth,
    futureTreatmentMinutes,
  };
}
