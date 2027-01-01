import type { ClientsNeedingAttention } from "./clients-needing-attention";
import type { MissingRecordsAssistant } from "./missing-records-assistant";
import type { ProcedureActionMetrics } from "./practice-metrics";
import { supplyExpiryState } from "@/lib/record-keeping/expiry";
import { sterileItemHref } from "@/lib/record-keeping/sterile-item-focus";
import type { DisinfectantNotice } from "@/lib/notifications/disinfectant-alerts";

export type TodoKind =
  | "intake_review"
  | "no_services"
  | "payment_setup"
  | "charting"
  | "aftercare"
  | "probe_lot"
  | "intake_incomplete"
  | "treatment_memory"
  | "records_details"
  | "supply_expiry"
  | "disinfectant_due";

export type TodoSubjectKind = "client" | "supply" | "studio";

export type TodoSubject = {
  kind: TodoSubjectKind;
  id: string;
  label: string;
};

export type TodoAction = {
  href: string;
  label: string;
};

export type DashboardTodoItem = {
  id: string;
  kind: TodoKind;
  subject: TodoSubject;
  reason: string;
  detail: string | null;
  action: TodoAction;
  priority: number;
  occurredAt: string | null;
  state?: string;
  tone: "urgent" | "normal";
  status?: { label: string; tone: DisinfectantNotice["tone"] };
};

export const TODO_PRIORITY: Record<TodoKind, number> = {
  intake_review: 10,
  no_services: 11,
  disinfectant_due: 12,
  supply_expiry: 12,
  charting: 20,
  aftercare: 21,
  probe_lot: 22,
  intake_incomplete: 23,
  treatment_memory: 30,
  records_details: 32,
  payment_setup: 40,
};

const SUPPLY_EXPIRING_SOON_PRIORITY = 31;
const DISINFECTANT_PRIORITY: Record<DisinfectantNotice["state"], number> = {
  overdue: TODO_PRIORITY.disinfectant_due,
  due_today: 13,
  due_tomorrow: 14,
};

function newerFirst(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? 1 : -1;
}

export function compareTodoItems(
  a: DashboardTodoItem,
  b: DashboardTodoItem,
): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  const byDate = newerFirst(a.occurredAt, b.occurredAt);
  if (byDate !== 0) return byDate;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export type TodoStudioSignals = {
  isOwner: boolean;
  intakesAwaitingReviewCount: number;
  activeServicesCount: number;
  staffManaged?: boolean;
  paymentStatus: {
    hasAccount: boolean;
    onboardingCompleted: boolean;
    payoutsEnabled: boolean;
  } | null;
};

export type TodoSupplyInput = {
  id: string;
  item_description: string;
  manufacturer_name: string;
  expiry_date: string | null;
};

export type BuildDashboardTodoInput = {
  assistant: MissingRecordsAssistant;
  attention?: ClientsNeedingAttention;
  supplies: ReadonlyArray<TodoSupplyInput>;
  disinfectants?: ReadonlyArray<DisinfectantNotice>;
  metrics: ProcedureActionMetrics;
  studio: TodoStudioSignals;
  todayLocal: string;
};

export const TODO_DISCLOSURE_LIMIT = 50;

export const TODO_COMPACT_COUNT = 8;

export type DashboardTodo = {
  items: DashboardTodoItem[];
  hasItems: boolean;
  moreCount: number;
};

const ASSISTANT_KIND: Record<string, TodoKind> = {
  charting: "charting",
  aftercare: "aftercare",
  probe_lot: "probe_lot",
  intake: "intake_incomplete",
};

export function buildDashboardTodo(
  input: BuildDashboardTodoInput,
): DashboardTodo {
  const items: DashboardTodoItem[] = [];

  const { studio } = input;
  if (studio.intakesAwaitingReviewCount > 0) {
    const n = studio.intakesAwaitingReviewCount;
    items.push({
      id: "intake_review:studio",
      kind: "intake_review",
      subject: { kind: "studio", id: "studio", label: "Client intakes" },
      reason: `${n} ${n === 1 ? "intake" : "intakes"} awaiting review`,
      detail:
        "Open the client to read the submitted answers and mark reviewed.",
      action: { href: "/clients", label: "Open clients" },
      priority: TODO_PRIORITY.intake_review,
      occurredAt: null,
      state: `n${n}`,
      tone: "urgent",
    });
  }

  if (studio.isOwner && studio.activeServicesCount === 0) {
    items.push({
      id: "no_services:studio",
      kind: "no_services",
      subject: { kind: "studio", id: "studio", label: "Booking" },
      reason: "No services yet",
      detail: studio.staffManaged
        ? "Add at least one active service so appointments can be booked."
        : "Clients can't book until at least one active service exists.",
      action: { href: "/settings/services", label: "Add a service" },
      priority: TODO_PRIORITY.no_services,
      occurredAt: null,
      state: "none",
      tone: "urgent",
    });
  }

  if (studio.isOwner && studio.paymentStatus) {
    const p = studio.paymentStatus;
    const nudge = !p.hasAccount
      ? {
          step: "no_account",
          reason: "Stripe not connected yet",
          detail: studio.staffManaged
            ? "Connect when you're ready to accept payments."
            : "Public booking still works without it. Connect when you're ready to accept payments.",
          label: "Open Payments",
        }
      : !p.onboardingCompleted
        ? {
            step: "onboarding_incomplete",
            reason: "Stripe setup not finished",
            detail:
              "A few details are still needed. Continue setup when you have a minute.",
            label: "Continue setup",
          }
        : !p.payoutsEnabled
          ? {
              step: "payouts_disabled",
              reason: "Payout setup needs attention",
              detail: "Stripe is connected, but payouts aren't ready yet.",
              label: "Open Payments",
            }
          : null;
    if (nudge) {
      items.push({
        id: "payment_setup:studio",
        kind: "payment_setup",
        subject: { kind: "studio", id: "studio", label: "Payments" },
        reason: nudge.reason,
        detail: nudge.detail,
        action: { href: "/settings/payments", label: nudge.label },
        priority: TODO_PRIORITY.payment_setup,
        occurredAt: null,
        state: nudge.step,
        tone: "normal",
      });
    }
  }

  for (const item of input.assistant.items) {
    const kind = ASSISTANT_KIND[item.type];
    if (!kind) continue;
    items.push({
      id: `${kind}:${item.clientId}`,
      kind,
      subject: { kind: "client", id: item.clientId, label: item.clientName },
      reason: item.chip,
      detail: item.reason,
      action: { href: item.href, label: item.actionLabel },
      priority: TODO_PRIORITY[kind],
      occurredAt: item.date,
      tone: "normal",
    });
  }

  for (const c of input.attention?.clients ?? []) {
    const reasons: string[] = [];
    if (c.hasWatch) reasons.push("Watch note");
    if (c.notableReactionLabel) {
      reasons.push(`Latest recorded reaction: ${c.notableReactionLabel}`);
    }
    if (reasons.length === 0) continue;
    const tolerance =
      c.latestToleranceRating != null
        ? `Latest tolerance: ${c.latestToleranceRating}/5`
        : null;
    const detail = [c.previewLine || null, tolerance]
      .filter(Boolean)
      .join(" · ");
    items.push({
      id: `treatment_memory:${c.clientId}`,
      kind: "treatment_memory",
      subject: { kind: "client", id: c.clientId, label: c.clientName },
      reason: reasons.join(" · "),
      detail: detail || null,
      action: { href: `/clients/${c.clientId}`, label: "Open client" },
      priority: TODO_PRIORITY.treatment_memory,
      occurredAt: c.attentionDate,
      state: c.stateStamp,
      tone: "normal",
    });
  }

  for (const s of input.supplies) {
    const state = supplyExpiryState(s.expiry_date, input.todayLocal);
    if (state === "neutral") continue;
    const expired = state === "expired";
    items.push({
      id: `supply_expiry:${s.id}`,
      kind: "supply_expiry",
      subject: { kind: "supply", id: s.id, label: s.item_description },
      reason: expired
        ? "Expired"
        : state === "today"
          ? "Expires today"
          : "Expires soon",
      detail: s.manufacturer_name || null,
      action: { href: sterileItemHref(s.id), label: "Open record" },
      priority: expired
        ? TODO_PRIORITY.supply_expiry
        : SUPPLY_EXPIRING_SOON_PRIORITY,
      occurredAt: s.expiry_date,
      state: `${state}-${s.expiry_date}`,
      tone: expired ? "urgent" : "normal",
    });
  }

  for (const d of input.disinfectants ?? []) {
    items.push({
      id: `disinfectant_due:${d.recordId}`,
      kind: "disinfectant_due",
      subject: { kind: "supply", id: d.recordId, label: d.contextLabel },
      reason: d.title,
      detail: `Replace by ${d.dueDate}`,
      action: { href: d.href, label: "Open record" },
      priority: DISINFECTANT_PRIORITY[d.state],
      occurredAt: d.dueDate,
      state: `${d.state}-${d.dueDate}`,
      tone: d.state === "overdue" ? "urgent" : "normal",
      status: { label: d.stage, tone: d.tone },
    });
  }

  if (input.metrics.recordsMissingDetails > 0) {
    const n = input.metrics.recordsMissingDetails;
    items.push({
      id: "records_details:studio",
      kind: "records_details",
      subject: { kind: "studio", id: "studio", label: "Procedure records" },
      reason: `${n} ${n === 1 ? "record is" : "records are"} missing client or operator details`,
      detail: `Across the studio's ${input.metrics.reviewedSessions} most recent charted sessions.`,
      action: {
        href: "/records?section=procedures",
        label: "Open records",
      },
      priority: TODO_PRIORITY.records_details,
      occurredAt: null,
      state: `n${n}`,
      tone: "normal",
    });
  }

  const ordered = [...items].sort(compareTodoItems);

  const seen = new Set<string>();
  const deduped: DashboardTodoItem[] = [];
  for (const item of ordered) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    deduped.push(item);
  }

  const final = deduped;

  const moreCount =
    Math.max(
      0,
      input.attention ? input.attention.totalClients - input.attention.clients.length : 0,
    ) +
    Math.max(
      0,
      input.assistant.totalFound - input.assistant.items.length,
    );

  return { items: final, hasItems: final.length > 0, moreCount };
}
