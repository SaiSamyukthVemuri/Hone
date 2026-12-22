import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { addDays } from "@/lib/booking/tz";
import { dashboardRebookCalendarHref } from "@/lib/calendar/dashboard-rebook";
import { DASHBOARD_DAY_PARAM, resolveSelectedDay } from "@/lib/dashboard/day-navigation";
import { buildMissingRecordsAssistant, chartIsOpen, type MissingRecordType } from "@/lib/dashboard/missing-records-assistant";
import { ROSTER_SCOPE_PARAM, type RosterScope } from "@/lib/dashboard/roster-scope";
import { practitionerIntakeReviewHref } from "@/lib/dashboard/today-intake";
import { resolveFinishAppointmentState } from "@/lib/sessions/finish-appointment";
import { fastChartUrl } from "@/lib/sessions/fast-chart-start";
import type { AppointmentStatus, IntakeStatus } from "@/lib/types/database";

export const END_OF_DAY_PATH = "/dashboard/end-of-day";

export type CloseoutGroup = "todo" | "waiting" | "follow_up";

const KINDS = {
  outcome: { group: "todo", label: "Not marked completed or no-show" },
  unfinished: { group: "todo", label: "Visit not finished" },
  charting: { group: "todo", label: "Chart missing" },
  chart_open: { group: "todo", label: "Chart not finished" },
  aftercare: { group: "todo", label: "Aftercare not marked" },
  probe_lot: { group: "todo", label: "Probe lot missing" },
  client_details: { group: "todo", label: "Client details missing" },
  intake_review: { group: "todo", label: "Intake to review" },
  postcare_failed: { group: "todo", label: "Aftercare email failed" },
  payment_due: { group: "todo", label: "Not paid yet" },
  payment_unconfirmed: { group: "todo", label: "Payment not confirmed" },
  refund_review: { group: "todo", label: "Refund to review" },
  intake_incomplete: { group: "waiting", label: "Intake not submitted" },
  consent: { group: "waiting", label: "Form not signed" },
  payment_owing: { group: "waiting", label: "Still owes" },
  refund_pending: { group: "waiting", label: "Refund on its way" },
  postcare: { group: "follow_up", label: "Aftercare email not sent" },
  rebook: { group: "follow_up", label: "No next booking" },
} as const satisfies Record<string, { group: CloseoutGroup; label: string }>;

export type CloseoutKind = keyof typeof KINDS;

export type CloseoutAction =
  | { type: "link"; label: string; href: string }
  | { type: "checkout"; label: string; appointmentId: string };

export type CloseoutItem = {
  key: string;
  kind: CloseoutKind;
  group: CloseoutGroup;
  label: string;
  detail: string;
  action: CloseoutAction;
};

export type DayChart = {
  id: string;
  startedAt: string;
  chartedAreas: number;
  blockIdsMissingLot: readonly string[];
  aftercareExplainedAt: string | null;
  chartCompletedAt: string | null;
  chartCompletionTracked: boolean | null;
};

export type DayVisit = {
  appointmentId: string | null;
  status: AppointmentStatus | null;
  startsAt: string;
  endsAt: string | null;
  client: { id: string; displayName: string; email: string | null; archived: boolean; missingDetails: readonly string[] };
  service: { name: string; consultation: boolean } | null;
  practitioner: { id: string; name: string } | null;
  charts: readonly DayChart[];
  postcare: { configured: boolean; sentAt: string | null; failedAt: string | null; claimedAt: string | null; attempts: number };
  intake: IntakeStatus | null;
  formsToSign: number;
  payment: { state: AppointmentPaymentState; billed: boolean; transferPending: boolean } | null;
  hasNextVisit: boolean | null;
};

export type CloseoutVisit = {
  key: string;
  visit: DayVisit;
  items: CloseoutItem[];
  paymentUntracked: boolean;
};

export type EndOfDay = {
  open: CloseoutVisit[];
  waiting: CloseoutVisit[];
  finished: CloseoutVisit[];
  upcoming: number;
  todoCount: number;
};

export const DAY_CHECKS = {
  payments: "payments",
  intake: "intake forms",
  forms: "consent forms",
  next_visit: "next visits",
} as const;
export type DayCheck = keyof typeof DAY_CHECKS;

export type EndOfDayView = EndOfDay & { unchecked: DayCheck[]; paymentsUsed: boolean };

export type CloseoutContext = {
  nowMs: number;
  todayLocal: string;
  viewerPractitionerId: string;
  viewerIsOwner: boolean;
  paymentsUsed: boolean;
};

const ACTION_FOR: Record<Exclude<MissingRecordType, "intake">, string> = {
  unfinished: "Finish visit",
  charting: "Open chart",
  chart_open: "Finish chart",
  aftercare: "Mark aftercare",
  probe_lot: "Add lot",
};

// Constraint: an open chart is listed at once here; the wait in chartIsOpen is for the dashboard only.
const PAST_ANY_WAIT = Number.POSITIVE_INFINITY;

const link = (label: string, href: string): CloseoutAction => ({ type: "link", label, href });

function item(kind: CloseoutKind, detail: string, action: CloseoutAction, suffix = ""): CloseoutItem {
  return { key: suffix ? `${kind}:${suffix}` : kind, kind, group: KINDS[kind].group, label: KINDS[kind].label, detail, action };
}

const sessionHref = (clientId: string, sessionId: string, anchor: string) => `/clients/${clientId}/sessions/${sessionId}#${anchor}`;

export function visitHasEnded(visit: Pick<DayVisit, "startsAt" | "endsAt">, nowMs: number): boolean {
  return Date.parse(visit.endsAt ?? visit.startsAt) <= nowMs;
}

function recordItems(visit: DayVisit, ctx: CloseoutContext): CloseoutItem[] {
  const { client, charts, appointmentId, status } = visit;
  const base = { clientId: client.id, clientName: client.displayName, startedAt: visit.startsAt };
  const charted = charts.some((c) => c.chartedAreas > 0);
  const main = charts[0];
  const records = buildMissingRecordsAssistant({
    unfinishedAppointments: appointmentId && status === "confirmed" && main ? [{ ...base, appointmentId, sessionId: main.id }] : [],
    unchartedAppointments: appointmentId && status === "completed" && !charted ? [{ ...base, appointmentId }] : [],
    sessions: charts.map((c) => ({
      ...base,
      sessionId: c.id,
      hasTreatmentArea: c.chartedAreas > 0,
      aftercareMarked: c.aftercareExplainedAt !== null,
      probeLotMissing: c.blockIdsMissingLot.length > 0,
      chartOpen: chartIsOpen(
        { started_at: c.startedAt, chart_completed_at: c.chartCompletedAt, chart_completion_tracked: c.chartCompletionTracked },
        c.chartedAreas > 0,
        PAST_ANY_WAIT,
      ),
    })),
    incompleteIntakes: [],
    limit: Number.POSITIVE_INFINITY,
  });

  const out: CloseoutItem[] = [];
  for (const r of records.allItems ?? []) {
    if (r.type === "intake") continue;
    const chart = charts.find((c) => c.id === r.sessionId);
    const suffix = r.sessionId && charts.length > 1 ? r.sessionId : "";
    const act = (href: string) => link(ACTION_FOR[r.type as keyof typeof ACTION_FOR], href);
    if (r.type === "charting") out.push(chartingItem(visit, main, ctx));
    else if (!chart) continue;
    else if (r.type === "probe_lot") {
      const n = chart.blockIdsMissingLot.length;
      out.push(item("probe_lot", n === 1 ? "One treated area has no probe lot." : `${n} treated areas have no probe lot.`, act(fastChartUrl(client.id, chart.id, chart.blockIdsMissingLot[0]!)), suffix));
    } else {
      const detail = r.type === "unfinished"
        ? charted ? "The visit has ended but is not marked completed." : "The visit has ended and nothing is charted yet."
        : r.type === "chart_open" ? "Treatment is charted but the chart is still open." : "Aftercare and risks are not marked as explained.";
      out.push(item(r.type, detail, act(sessionHref(client.id, chart.id, "finish-appointment")), suffix));
    }
  }

  if (appointmentId && status === "confirmed" && !main) {
    out.unshift(item("outcome", "The visit time has passed.", link("Open visit", `/calendar/${appointmentId}`)));
  }
  if (!appointmentId && main && !charted) {
    out.unshift(item("charting", "A chart was started and nothing is charted yet.", link("Open chart", sessionHref(client.id, main.id, "chart-treatment"))));
  }
  if (main && client.missingDetails.length > 0) {
    out.push(item("client_details", `Add ${listWords(client.missingDetails)}.`, link("Edit client", `/clients/${client.id}/edit`)));
  }
  return out;
}

function chartingItem(visit: DayVisit, main: DayChart | undefined, ctx: CloseoutContext): CloseoutItem {
  const { client, appointmentId, practitioner } = visit;
  if (main) return item("charting", "The chart is open but nothing is charted.", link("Open chart", sessionHref(client.id, main.id, "chart-treatment")));
  if (practitioner && practitioner.id !== ctx.viewerPractitionerId) {
    return item("charting", `Only ${practitioner.name} can start this chart.`, link("Open visit", `/calendar/${appointmentId}`));
  }
  return item("charting", "The visit is completed with no chart.", link("Start chart", `/clients/${client.id}/sessions/new?appointment_id=${appointmentId}`));
}

export function listWords(words: readonly string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function moneyItem(visit: DayVisit, ctx: CloseoutContext): CloseoutItem | null {
  const { payment, appointmentId, status, charts, client } = visit;
  // Security: payment states are the owner's; no other role gets a payment line, whatever the caller passed in.
  if (!payment || !appointmentId || !ctx.viewerIsOwner) return null;
  const open = link("Open payment", charts[0] ? sessionHref(client.id, charts[0].id, "session-payment") : `/calendar/${appointmentId}`);
  const checkout = (label: string): CloseoutAction => (status === "completed" ? { type: "checkout", label, appointmentId } : open);
  if (payment.transferPending) return item("payment_unconfirmed", "A transfer is waiting to be confirmed.", checkout("Manage payments"));
  switch (payment.state) {
    case "chargeable":
    case "no_session":
      return status === "completed" && ctx.paymentsUsed ? item("payment_due", "No payment is recorded for this visit.", checkout("Checkout")) : null;
    case "processing":
      return item("payment_unconfirmed", "The card payment has not been confirmed yet.", open);
    case "unavailable":
      return payment.billed ? item("payment_unconfirmed", "A payment on this visit is not settled yet.", checkout("Manage payments")) : null;
    case "refund_action":
    case "refund_needs_review":
    case "refund_review":
      return item("refund_review", "A refund on this visit needs a look.", open);
    case "refund_pending":
      return item("refund_pending", "The refund has been sent and is not confirmed yet.", open);
    case "settled_owing":
    case "settled_collected_none":
      return item("payment_owing", "Recorded as still owing.", checkout("Record payment"));
    case "settled_cash_part":
    case "settled_e_transfer_part":
    case "settled_other_part":
      return item("payment_owing", "Part of the fee was paid.", open);
    default:
      return null;
  }
}

function clientItems(visit: DayVisit): CloseoutItem[] {
  const { client, intake, formsToSign, service } = visit;
  const out: CloseoutItem[] = [];
  if (intake === "submitted") out.push(item("intake_review", "The client has sent their intake.", link("Review intake", practitionerIntakeReviewHref(client.id))));
  if (intake === "in_progress") out.push(item("intake_incomplete", "The client started it and has not sent it.", link("Open intake", practitionerIntakeReviewHref(client.id))));
  if (formsToSign > 0 && !service?.consultation) {
    out.push(item("consent", formsToSign === 1 ? "One form needs the client's signature." : `${formsToSign} forms need the client's signature.`, link("Open forms", `/clients/${client.id}?tab=health`)));
  }
  return out;
}

function followUpItems(visit: DayVisit, ctx: CloseoutContext): CloseoutItem[] {
  const { appointmentId, status, charts, client, service, postcare } = visit;
  if (!appointmentId) return [];
  const out: CloseoutItem[] = [];
  if (status === "completed" && charts[0]) {
    const finish = resolveFinishAppointmentState({
      chartedBlockCount: charts[0].chartedAreas,
      aftercareExplainedAt: charts[0].aftercareExplainedAt,
      appointment: { id: appointmentId, status, startsAt: visit.startsAt, endsAt: visit.endsAt },
      clientEmail: client.email,
      postcareConfigured: postcare.configured,
      isOwner: ctx.viewerIsOwner,
      postcareSentAt: postcare.sentAt,
      postcareFailedAt: postcare.failedAt,
      postcareClaimedAt: postcare.claimedAt,
      postcareSendAttempts: postcare.attempts,
      serviceModality: service?.consultation ? "consultation" : null,
      nowMs: ctx.nowMs,
    }).postcare;
    const href = sessionHref(client.id, charts[0].id, "finish-appointment");
    if (finish.kind === "failed") out.push(item("postcare_failed", "The email did not go out.", link("Send again", href)));
    if (finish.kind === "not_sent" && !finish.requiresConsultationConfirmation) out.push(item("postcare", "It has not been sent to the client.", link("Send aftercare", href)));
  }
  if (visit.hasNextVisit === false && (status === "completed" || status === "no_show")) {
    out.push(item("rebook", "Nothing is booked after this visit.", link("Rebook", dashboardRebookCalendarHref(appointmentId, ctx.todayLocal))));
  }
  return out;
}

export function closeoutItems(visit: DayVisit, ctx: CloseoutContext): CloseoutItem[] {
  const money = moneyItem(visit, ctx);
  const happened = visit.status !== "no_show";
  const live = !visit.client.archived;
  const items = [
    ...(happened && live ? recordItems(visit, ctx) : []),
    ...(happened && live ? clientItems(visit) : []),
    ...(money ? [money] : []),
    ...(live ? followUpItems(visit, ctx) : []),
  ];
  const order: CloseoutGroup[] = ["todo", "waiting", "follow_up"];
  return order.flatMap((group) => items.filter((i) => i.group === group));
}

export function buildEndOfDay(visits: readonly DayVisit[], ctx: CloseoutContext): EndOfDay {
  const out: EndOfDay = { open: [], waiting: [], finished: [], upcoming: 0, todoCount: 0 };
  const byStart = [...visits].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  for (const visit of byStart) {
    if (visit.status === "cancelled") continue;
    if (visit.status === "confirmed" && !visitHasEnded(visit, ctx.nowMs)) {
      out.upcoming += 1;
      continue;
    }
    const items = closeoutItems(visit, ctx);
    const todo = items.filter((i) => i.group === "todo").length;
    out.todoCount += todo;
    const place = todo > 0 ? out.open : items.some((i) => i.group === "waiting") ? out.waiting : out.finished;
    place.push({ key: visit.appointmentId ?? visit.charts[0]?.id ?? visit.startsAt, visit, items, paymentUntracked: ctx.viewerIsOwner && !visit.appointmentId });
  }
  return out;
}

export function resolveCloseoutDay(raw: string | string[] | undefined, todayLocal: string): string {
  const day = resolveSelectedDay(raw, todayLocal);
  return day > todayLocal ? todayLocal : day;
}

export function nextCloseoutDay(day: string, todayLocal: string): string | null {
  return day < todayLocal ? addDays(day, 1) : null;
}

export function endOfDayHref(args: { day?: string; todayLocal?: string; who?: RosterScope | null }): string {
  const params = new URLSearchParams();
  if (args.day && args.day !== args.todayLocal) params.set(DASHBOARD_DAY_PARAM, args.day);
  if (args.who) params.set(ROSTER_SCOPE_PARAM, args.who);
  const query = params.toString();
  return query ? `${END_OF_DAY_PATH}?${query}` : END_OF_DAY_PATH;
}
