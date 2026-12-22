import { createClient } from "@/lib/supabase/server";
import { readInChunks } from "./in-chunks";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
import {
  resolvePeriodRange,
  type ReportingPeriod,
} from "@/lib/booking/reporting-period";
import {
  getClientProcedureRecords,
  type ClientProcedureRecord,
} from "@/lib/record-keeping/queries";

export type AppointmentMetricsInput = ReadonlyArray<{
  status: string;
  starts_at: string;
  cancellation_reason: string | null;
  price_cents: number | null;
}>;

export type AppointmentMetrics = {
  total: number;
  completed: number;
  upcoming: number;
  cancelled: number;
  noShows: number;
  lateCancellations: number;
  bookedValueCents: number;
  completedValueCents: number;
};

export function summarizeAppointments(
  rows: AppointmentMetricsInput,
  nowIso: string,
): AppointmentMetrics {
  const m: AppointmentMetrics = {
    total: rows.length,
    completed: 0,
    upcoming: 0,
    cancelled: 0,
    noShows: 0,
    lateCancellations: 0,
    bookedValueCents: 0,
    completedValueCents: 0,
  };
  for (const r of rows) {
    const price = r.price_cents ?? 0;
    if (r.status === "completed") {
      m.completed += 1;
      m.bookedValueCents += price;
      m.completedValueCents += price;
    } else if (r.status === "confirmed") {
      m.bookedValueCents += price;
      if (r.starts_at > nowIso) m.upcoming += 1;
    } else if (r.status === "cancelled") {
      m.cancelled += 1;
      if (r.cancellation_reason === "late_cancellation") {
        m.lateCancellations += 1;
      }
    } else if (r.status === "no_show") {
      m.noShows += 1;
    }
  }
  return m;
}

export type ProcedureActionMetrics = {
  reviewedSessions: number;
  incompleteRecords: number;
  missingProbeLots: number;
  aftercareNotMarked: number;
  recordsMissingDetails: number;
  detailGaps?: Array<{
    sessionId: string;
    clientId: string;
    clientName: string;
    startedAt: string;
    practitionerId?: string | null;
  }>;
};

export function summarizeProcedureCompleteness(
  records: ReadonlyArray<ClientProcedureRecord>,
): ProcedureActionMetrics {
  let incomplete = 0;
  let missingLots = 0;
  let aftercareNotMarked = 0;
  let missingDetails = 0;
  const detailGaps: NonNullable<ProcedureActionMetrics["detailGaps"]> = [];
  for (const r of records) {
    const areaLotsMissing = r.areas.filter(
      (a) => !a.probeLotNumber?.trim(),
    ).length;
    missingLots += areaLotsMissing;
    if (!r.aftercareExplainedAt) aftercareNotMarked += 1;
    const detailsMissing =
      !r.dateOfBirth ||
      !r.phone?.trim() ||
      !r.email?.trim() ||
      !r.address?.trim() ||
      !r.operatorName ||
      r.areas.length === 0;
    if (detailsMissing) {
      missingDetails += 1;
      detailGaps.push({
        sessionId: r.sessionId,
        clientId: r.clientId,
        clientName: r.clientName,
        startedAt: r.startedAt,
        practitionerId: r.practitionerId ?? null,
      });
    }
    const missingAny =
      detailsMissing || areaLotsMissing > 0 || !r.aftercareExplainedAt;
    if (missingAny) incomplete += 1;
  }
  return {
    reviewedSessions: records.length,
    incompleteRecords: incomplete,
    missingProbeLots: missingLots,
    aftercareNotMarked,
    recordsMissingDetails: missingDetails,
    detailGaps,
  };
}

export const CHARTED_WINDOW_DAYS = 7;

export const PROCEDURE_RECORD_WINDOW = 100;
export const CHARTED_WITHIN_MS = 24 * 60 * 60 * 1000;

export type ChartedWithin24hInput = ReadonlyArray<{
  endsAt: string;
  firstChartedAt: string | null;
}>;

export type ChartedWithin24hMetrics = {
  completedCount: number;
  chartedWithin24hCount: number;
};

export function summarizeChartedWithin24h(
  rows: ChartedWithin24hInput,
): ChartedWithin24hMetrics {
  let charted = 0;
  for (const r of rows) {
    if (!r.firstChartedAt) continue;
    const endsMs = new Date(r.endsAt).getTime();
    const chartedMs = new Date(r.firstChartedAt).getTime();
    if (!Number.isFinite(endsMs) || !Number.isFinite(chartedMs)) continue;
    if (chartedMs - endsMs <= CHARTED_WITHIN_MS) charted += 1;
  }
  return { completedCount: rows.length, chartedWithin24hCount: charted };
}

export type TestPaymentMetrics = {
  prepared: number;
  charged: number;
  refunds: number;
};

export type AppointmentCounts = Omit<
  AppointmentMetrics,
  "bookedValueCents" | "completedValueCents"
>;

export type PracticeMoneyMetrics = {
  bookedValueCents: number;
  completedValueCents: number;
  testPayments: TestPaymentMetrics;
};

export type PracticeDashboardMetrics = {
  period: ReportingPeriod;
  periodLabel: string;
  appointments: AppointmentCounts;
  money: PracticeMoneyMetrics | null;
  actions: ProcedureActionMetrics;
  chartedWithin24h: ChartedWithin24hMetrics;
};

export async function getPracticeDashboardMetrics(
  studioId: string,
  timezone: string,
  period: ReportingPeriod,
  viewer: { viewerIsOwner: true },
): Promise<PracticeDashboardMetrics> {
  if (viewer.viewerIsOwner !== true) {
    throw new Error("Practice metrics are owner-only");
  }
  const includeMoney = true;
  const todayLocal = todayInTz(timezone);
  const range = resolvePeriodRange(todayLocal, period);
  const startUtc = utcInstantFromLocal(range.startLocal, "00:00", timezone);
  const endUtc = utcInstantFromLocal(
    range.endLocalExclusive,
    "00:00",
    timezone,
  );

  const supabase = await createClient();
  const nowIso = new Date().toISOString();
  const windowStartIso = new Date(
    Date.now() - CHARTED_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  const loadChartTimes = async () => {
    const { data: completedAppts, error: completedError } = await supabase
      .from("appointments")
      .select("id, ends_at")
      .eq("studio_id", studioId)
      .eq("status", "completed")
      .gte("ends_at", windowStartIso)
      .lte("ends_at", nowIso);
    if (completedError) throw new Error("Failed to load practice metrics");
    const completedRows = (completedAppts ?? []) as Array<{
      id: string;
      ends_at: string;
    }>;
    const firstChartedByAppointment = new Map<string, string>();
    if (completedRows.length > 0) {
      const linkedRead = await readInChunks<{ id: string; appointment_id: string }>(
        completedRows.map((r) => r.id),
        (chunk) =>
          supabase
            .from("sessions")
            .select("id, appointment_id")
            .eq("studio_id", studioId)
            .in("appointment_id", chunk)
            .is("deleted_at", null),
      );
      if (!linkedRead.ok) throw new Error("Failed to load practice metrics");
      const sessionToAppointment = new Map(
        linkedRead.rows.map((s) => [s.id, s.appointment_id]),
      );
      if (sessionToAppointment.size > 0) {
        const blocksRead = await readInChunks<{ session_id: string; created_at: string }>(
          [...sessionToAppointment.keys()],
          (chunk) =>
            supabase
              .from("session_blocks")
              .select("session_id, created_at")
              .eq("studio_id", studioId)
              .in("session_id", chunk)
              .is("deleted_at", null),
        );
        if (!blocksRead.ok) throw new Error("Failed to load practice metrics");
        for (const b of blocksRead.rows) {
          const apptId = sessionToAppointment.get(b.session_id);
          if (!apptId) continue;
          const existing = firstChartedByAppointment.get(apptId);
          if (!existing || b.created_at < existing) {
            firstChartedByAppointment.set(apptId, b.created_at);
          }
        }
      }
    }
    return { completedRows, firstChartedByAppointment };
  };
  const [
    { data: apptRows, error: appointmentsError },
    { data: paymentRows, error: paymentsError },
    { data: refundRows, error: refundsError },
    procedureRecords,
    { completedRows, firstChartedByAppointment },
  ] = await Promise.all([
      supabase
        .from("appointments")
        .select(
          includeMoney
            ? "status, starts_at, cancellation_reason, service:services(price_cents)"
            : "status, starts_at, cancellation_reason",
        )
        .eq("studio_id", studioId)
        .gte("starts_at", startUtc.toISOString())
        .lt("starts_at", endUtc.toISOString()),
      includeMoney
        ? supabase
            .from("payment_charge_attempts")
            .select("id, status, refund_status")
            .eq("studio_id", studioId)
            .eq("stripe_livemode", inferStripeLivemode())
            .gte("created_at", startUtc.toISOString())
            .lt("created_at", endUtc.toISOString())
        : Promise.resolve({ data: null, error: null }),
      includeMoney
        ? supabase
            .from("payment_refunds")
            .select("attempt_id")
            .eq("studio_id", studioId)
            .eq("legacy", false)
            .eq("status", "succeeded")
            .gte("requested_at", startUtc.toISOString())
        : Promise.resolve({ data: null, error: null }),
      getClientProcedureRecords(studioId, { limit: PROCEDURE_RECORD_WINDOW }),
      loadChartTimes(),
    ]);
  if (appointmentsError || paymentsError || refundsError) {
    throw new Error("Failed to load practice metrics");
  }
  const chartedWithin24h = summarizeChartedWithin24h(
    completedRows.map((r) => ({
      endsAt: r.ends_at,
      firstChartedAt: firstChartedByAppointment.get(r.id) ?? null,
    })),
  );

  const { bookedValueCents, completedValueCents, ...appointments } = summarizeAppointments(
    ((apptRows ?? []) as unknown as Array<{
      status: string;
      starts_at: string;
      cancellation_reason: string | null;
      service?: { price_cents: number | null } | { price_cents: number | null }[] | null;
    }>).map((r) => {
      const svc = Array.isArray(r.service) ? r.service[0] : r.service;
      return {
        status: r.status,
        starts_at: r.starts_at,
        cancellation_reason: r.cancellation_reason,
        price_cents: svc?.price_cents ?? null,
      };
    }),
    new Date().toISOString(),
  );

  const testPayments: TestPaymentMetrics = {
    prepared: 0,
    charged: 0,
    refunds: 0,
  };
  const recordedRefunds = new Map<string, number>();
  for (const r of (refundRows ?? []) as Array<{ attempt_id: string | null }>) {
    if (r.attempt_id) recordedRefunds.set(r.attempt_id, (recordedRefunds.get(r.attempt_id) ?? 0) + 1);
  }
  for (const p of (paymentRows ?? []) as Array<{
    id: string;
    status: string;
    refund_status: string | null;
  }>) {
    if (p.status === "ready" || p.status === "pending_stripe") {
      testPayments.prepared += 1;
    }
    if (p.status === "succeeded") testPayments.charged += 1;
    testPayments.refunds += recordedRefunds.get(p.id) ?? (p.refund_status === "succeeded" ? 1 : 0);
  }

  return {
    period,
    periodLabel: range.label,
    appointments,
    money: includeMoney
      ? { bookedValueCents, completedValueCents, testPayments }
      : null,
    actions: summarizeProcedureCompleteness(procedureRecords),
    chartedWithin24h,
  };
}

export async function getProcedureActionMetrics(
  studioId: string,
): Promise<ProcedureActionMetrics> {
  return summarizeProcedureCompleteness(
    await getClientProcedureRecords(studioId, { limit: PROCEDURE_RECORD_WINDOW }),
  );
}
