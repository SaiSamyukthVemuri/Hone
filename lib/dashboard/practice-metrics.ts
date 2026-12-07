import { createClient } from "@/lib/supabase/server";
import { readInChunks } from "./in-chunks";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
// The period vocabulary and its range algorithm live in the PURE layer
// (lib/booking/reporting-period). They were defined here until PR #646:
// this module reads service prices and payment_charge_attempts, so owning
// them forced every surface that merely wanted to know what "this week"
// means to depend on a money module. This module is now one of their
// consumers, not their home. Do not re-export them from here.
import {
  resolvePeriodRange,
  type ReportingPeriod,
} from "@/lib/booking/reporting-period";
import {
  getClientProcedureRecords,
  type ClientProcedureRecord,
} from "@/lib/record-keeping/queries";

// PR #208: Practice Dashboard V1 metrics. Read-only aggregation over
// EXISTING tables (appointments + services price join, sessions /
// session_blocks via the record-keeping procedure read, and
// CURRENT-mode payment_charge_attempts counts: the card labels flip
// between test and live with inferStripeLivemode()). No payment
// calculation, executor, or gate is touched; live payments remain
// disabled, so nothing here is "revenue": the UI labels everything
// as booked/completed SERVICE VALUE based on service menu prices.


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
  // Service-menu price totals; NOT collected revenue. Booked = active
  // bookings (confirmed + completed); appointments without a service
  // price contribute nothing (never invented).
  bookedValueCents: number;
  completedValueCents: number;
};

// Pure: fold appointment rows into the dashboard counts/values.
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
  // Dashboard V2 Part 2B. Records incomplete for a reason NO per-item To-do
  // covers: client DOB / phone / email / address, the operator, or a record
  // with no treatment area at all.
  //
  // Why this exists. `incompleteRecords` is a UNION that also counts the
  // aftercare and probe-lot gaps, and those two are now surfaced as their own
  // per-client, per-session To-do items by the missing-records assistant. A
  // To-do list built from `incompleteRecords` would therefore ask for the same
  // unresolved work twice, in two different units (a count over the 100 most
  // recent PROCEDURE RECORDS here vs a row per SESSION there) and over two
  // different windows. This is the same-loop, no-new-query complement:
  // everything `incompleteRecords` counts EXCEPT the two itemized gaps.
  //
  // `incompleteRecords` itself is unchanged: it remains the honest
  // completeness figure for any reporting surface that wants the union.
  recordsMissingDetails: number;
  // WS-DB. The SAME records `recordsMissingDetails` counts, itemized per session
  // so Needs attention can group them with that visit's other gaps. Additive:
  // the count above is unchanged and always equals this list's length.
  detailGaps?: Array<{
    sessionId: string;
    clientId: string;
    clientName: string;
    startedAt: string;
    // HON-48 B1: the session's practitioner, so the Dashboard's "Mine" can keep only the viewer's own gaps.
    practitionerId?: string | null;
  }>;
};

// Pure: completeness sweep over generated procedure records (the same
// shape Record Keeping renders). A record is incomplete when ANY of
// the health-inspection fields is missing: client DOB/phone/email/
// address, operator, at least one treatment area, a probe lot on
// every area, and the aftercare/risks mark.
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
    // The non-itemized half of the union, computed in the SAME pass so the two
    // can never drift and no extra read is issued.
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

// PR #225: charted-within-24h, the treatment-memory loop health
// metric. v1 definition (documented in docs/13):
//   Denominator: appointments with status 'completed' whose ends_at
//     falls in the ROLLING last 7 days (independent of the period
//     selector, so the denominator stays stable).
//   Numerator: those whose first treatment-area save (the earliest
//     non-deleted session_block.created_at on a LINKED, non-deleted
//     session) is at most 24 hours after the appointment's ends_at.
//   "Charted" requires at least one treatment area: a session row
//     with zero areas has no recorded treatment details and does not
//     count. Unlinked sessions are not counted (the charting flow
//     that completes an appointment also stamps the link, so a
//     completed appointment charted normally is always linked).
// Boundary: exactly 24h counts as within. This is practice-health
// feedback for the studio as a whole; it is never grouped or ranked
// by practitioner.
export const CHARTED_WINDOW_DAYS = 7;

// How many of the studio's most recent charted sessions the procedure-record
// completeness check looks at. Printed on Needs attention so a clean list is not
// read as "every session ever is complete" (Insurance N3).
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

// CURRENT-mode payment-attempt counts (the query is scoped by
// inferStripeLivemode()). The historical "testPayments" field/type names
// are kept for API stability; in a live deployment these are LIVE counts
// and the snapshot card labels them accordingly.
export type TestPaymentMetrics = {
  prepared: number;
  charged: number;
  refunds: number;
};

export type AppointmentCounts = Omit<
  AppointmentMetrics,
  "bookedValueCents" | "completedValueCents"
>;

// HON-44: studio money is OWNER-ONLY. It travels in its own object so a
// non-owner's metrics carry no money field at all, not a zero to hide.
export type PracticeMoneyMetrics = {
  bookedValueCents: number;
  completedValueCents: number;
  testPayments: TestPaymentMetrics;
};

export type PracticeDashboardMetrics = {
  period: ReportingPeriod;
  periodLabel: string;
  appointments: AppointmentCounts;
  // null for a non-owner: the price and payment reads were never issued.
  money: PracticeMoneyMetrics | null;
  actions: ProcedureActionMetrics;
  chartedWithin24h: ChartedWithin24hMetrics;
};

export async function getPracticeDashboardMetrics(
  studioId: string,
  timezone: string,
  period: ReportingPeriod,
  // REQUIRED, so every caller states who is looking. Membership RLS lets any
  // practitioner read service prices and payment_charge_attempts; HON-44
  // restricts studio totals to the owner, so the gate is here, before the read.
  //
  // WS-DB: the loader no longer RUNS for anyone else. Its other reads (the
  // studio-wide appointment counts and the charted-within-24h figures) are not
  // a non-owner's to load, so the type admits only `true` and a runtime refusal
  // backs it. A non-owner needs only the procedure-record roll-up, which has its
  // own loader below.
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
  const [
    { data: apptRows, error: appointmentsError },
    { data: paymentRows, error: paymentsError },
    procedureRecords,
    { data: completedAppts, error: completedError },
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
      // CURRENT-mode ledger counts for the period. (The pre-0101
      // all-rows-are-test-mode invariant is defunct: 0101 dropped that
      // CHECK, prepare stamps inferStripeLivemode(), and 0105 allows one
      // test AND one live attempt per slot: an unscoped count would mix
      // modes and could double-count a single real-world payment. The
      // card labels flip with the mode.)
      includeMoney
        ? supabase
            .from("payment_charge_attempts")
            .select("status, refund_status")
            .eq("studio_id", studioId)
            .eq("stripe_livemode", inferStripeLivemode())
            .gte("created_at", startUtc.toISOString())
            .lt("created_at", endUtc.toISOString())
        : Promise.resolve({ data: null, error: null }),
      // Same 100-session window as before; only the parameter shape
      // changed when PR #223 added the per-client filter option.
      getClientProcedureRecords(studioId, { limit: PROCEDURE_RECORD_WINDOW }),
      // PR #225 charted-within-24h denominator: completed
      // appointments that ENDED in the rolling last 7 days.
      supabase
        .from("appointments")
        .select("id, ends_at")
        .eq("studio_id", studioId)
        .eq("status", "completed")
        .gte("ends_at", windowStartIso)
        .lte("ends_at", nowIso),
    ]);
  // DAT-002: unread activity is unknown, not a successful empty period. Refuse
  // the snapshot through the existing route error boundary; never expose a
  // database diagnostic (which can quote clinical or payment row contents).
  if (appointmentsError || paymentsError || completedError) {
    throw new Error("Failed to load practice metrics");
  }

  // PR #225 numerator: earliest non-deleted treatment-area save on a
  // linked, non-deleted session, per completed appointment. Two
  // batched reads; no N+1.
  const completedRows = (completedAppts ?? []) as Array<{
    id: string;
    ends_at: string;
  }>;
  const firstChartedByAppointment = new Map<string, string>();
  if (completedRows.length > 0) {
    // CHUNKED (lib/dashboard/in-chunks.ts): a week of completed appointments,
    // and their sessions, in one `.in()` could overrun the gateway's ~8 KiB
    // request line, and neither read had a row-cap check. Any errored or
    // row-capped chunk refuses the snapshot, exactly as an error did.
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
  const chartedWithin24h = summarizeChartedWithin24h(
    completedRows.map((r) => ({
      endsAt: r.ends_at,
      firstChartedAt: firstChartedByAppointment.get(r.id) ?? null,
    })),
  );

  const { bookedValueCents, completedValueCents, ...appointments } = summarizeAppointments(
    // `unknown` first: the column list is chosen at runtime (owner vs not),
    // which the client's select-string type parser cannot follow.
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
  for (const p of (paymentRows ?? []) as Array<{
    status: string;
    refund_status: string | null;
  }>) {
    if (p.status === "ready" || p.status === "pending_stripe") {
      testPayments.prepared += 1;
    }
    if (p.status === "succeeded") testPayments.charged += 1;
    if (p.refund_status === "succeeded") testPayments.refunds += 1;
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

// The procedure-record roll-up on its own: the "records missing details" count
// every role sees on the To do / Needs attention list. Same 100-session window
// and the same summarizer as `getPracticeDashboardMetrics(...).actions`, so the
// number is identical; it just does not drag the owner's reads along.
export async function getProcedureActionMetrics(
  studioId: string,
): Promise<ProcedureActionMetrics> {
  return summarizeProcedureCompleteness(
    await getClientProcedureRecords(studioId, { limit: PROCEDURE_RECORD_WINDOW }),
  );
}
