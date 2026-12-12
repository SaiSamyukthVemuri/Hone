import type { IntakeAwaitingReview } from "./intakes-awaiting-review";
import type { MissingRecordsAssistant } from "./missing-records-assistant";
import type { DashboardTodo, DashboardTodoItem } from "./todo-model";
import { practitionerIntakeReviewHref } from "./today-intake";
import { cardHasReaction } from "./attention-card";
import { formatMoney, parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";

export const CHECK_UNAVAILABLE = "unavailable" as const;

export type AttentionIssueKind =
  | "intake_review"
  | "intake_incomplete"
  | "unfinished"
  | "charting"
  | "aftercare"
  | "probe_lot"
  | "record_details";

export type AttentionIssue = {
  kind: AttentionIssueKind;
  label: string;
  href: string;
  actionLabel: string;
};

export type AttentionEntry = {
  id: string;
  scope: "intake" | "session" | "appointment";
  tier: "preparation" | "documentation";
  clientId: string;
  clientName: string;
  occurredAt: string | null;
  issues: AttentionIssue[];
};

export type AttentionItemKind = AttentionIssueKind | "treatment_memory" | "unpaid" | "reversal_payer";

export type UnpaidAttention = {
  appointmentId: string;
  clientId: string;
  clientName: string;
  endsAt: string;
  balance: { kind: "owed"; outstandingCents: number; currency: string } | { kind: "unavailable" };
};

export type ReversalAttention = {
  refundId: string;
  appointmentId: string;
  clientId: string;
  clientName: string;
  at: string;
  amountCents: number;
  currency: string;
};

export type AttentionItem = {
  id: string;
  kind: AttentionItemKind;
  label: string;
  detail: string | null;
  href: string;
  actionLabel: string;
  stamp?: string | null;
  balance?: UnpaidAttention["balance"];
};

export type AttentionClient = {
  clientId: string;
  clientName: string;
  tier: "preparation" | "documentation";
  occurredAt: string | null;
  items: AttentionItem[];
  sharesNameWithAnotherClient: boolean;
};

export type NeedsAttention = {
  clients: AttentionClient[];
  studioItems: DashboardTodoItem[];
  itemCount: number;
  entries: AttentionEntry[];
  issueCount: number;
  others: DashboardTodoItem[];
  notReturnedCount: number;
  unavailableChecks: string[];
  detailsWindow: number | null;
};

const GROUPED_TODO_KINDS: ReadonlySet<DashboardTodoItem["kind"]> = new Set([
  "charting",
  "aftercare",
  "probe_lot",
  "intake_incomplete",
  "intake_review",
]);

function detailWithoutRepeats(reason: string, detail: string | null): string | null {
  if (!detail) return null;
  const printed = new Set(reason.split(" · ").map((c) => c.trim().toLowerCase()));
  const kept = detail
    .split(" · ")
    .map((c) => c.trim())
    .filter((c) => c !== "" && !printed.has(c.toLowerCase()));
  return kept.length > 0 ? kept.join(" · ") : null;
}

function newerFirst(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? 1 : -1;
}

export function buildNeedsAttention(input: {
  assistant: MissingRecordsAssistant;
  intakesAwaitingReview: ReadonlyArray<IntakeAwaitingReview>;
  todo: DashboardTodo;
  unavailableChecks?: ReadonlyArray<string>;
  upcomingVisitClientIds?: ReadonlySet<string>;
  detailsWindow?: number | null;
  treatmentMemoryNotReturned?: number;
  unpaid?: ReadonlyArray<UnpaidAttention>;
  reversals?: ReadonlyArray<ReversalAttention>;
  recordDetailGaps?: ReadonlyArray<{
    sessionId: string;
    clientId: string;
    clientName: string;
    startedAt: string;
  }>;
}): NeedsAttention {
  const byId = new Map<string, AttentionEntry>();

  const add = (entry: Omit<AttentionEntry, "issues">, issue: AttentionIssue) => {
    const existing = byId.get(entry.id);
    if (existing) {
      existing.issues.push(issue);
      if (newerFirst(entry.occurredAt, existing.occurredAt) < 0) {
        existing.occurredAt = entry.occurredAt;
      }
      return;
    }
    byId.set(entry.id, { ...entry, issues: [issue] });
  };

  const intakeTier = (clientId: string): AttentionEntry["tier"] =>
    !input.upcomingVisitClientIds || input.upcomingVisitClientIds.has(clientId)
      ? "preparation"
      : "documentation";

  for (const i of input.intakesAwaitingReview) {
    add(
      {
        id: `intake:${i.clientId}`,
        scope: "intake",
        tier: intakeTier(i.clientId),
        clientId: i.clientId,
        clientName: i.clientName,
        occurredAt: i.submittedAt || null,
      },
      {
        kind: "intake_review",
        label: "Intake awaiting review",
        href: practitionerIntakeReviewHref(i.clientId),
        actionLabel: "Review intake",
      },
    );
  }

  const allItems = input.assistant.allItems ?? [];
  for (const item of allItems) {
    if (item.type === "intake") {
      add(
        {
          id: `intake:${item.clientId}`,
          scope: "intake",
          tier: intakeTier(item.clientId),
          clientId: item.clientId,
          clientName: item.clientName,
          occurredAt: item.date,
        },
        {
          kind: "intake_incomplete",
          label: item.chip,
          href: item.href,
          actionLabel: item.actionLabel,
        },
      );
      continue;
    }
    if (item.type === "unfinished" && item.appointmentId) {
      add(
        {
          id: `appointment:${item.clientId}:${item.appointmentId}`,
          scope: "appointment",
          tier: "documentation",
          clientId: item.clientId,
          clientName: item.clientName,
          occurredAt: item.date,
        },
        {
          kind: "unfinished",
          label: item.chip,
          href: item.href,
          actionLabel: item.actionLabel,
        },
      );
      continue;
    }
    if (item.type === "charting" && item.appointmentId) {
      add(
        {
          id: `appointment:${item.clientId}:${item.appointmentId}`,
          scope: "appointment",
          tier: "documentation",
          clientId: item.clientId,
          clientName: item.clientName,
          occurredAt: item.date,
        },
        {
          kind: "charting",
          label: item.chip,
          href: item.href,
          actionLabel: item.actionLabel,
        },
      );
      continue;
    }
    if (
      (item.type === "aftercare" || item.type === "probe_lot") &&
      item.sessionId
    ) {
      add(
        {
          id: `session:${item.clientId}:${item.sessionId}`,
          scope: "session",
          tier: "documentation",
          clientId: item.clientId,
          clientName: item.clientName,
          occurredAt: item.date,
        },
        {
          kind: item.type,
          label: item.chip,
          href: item.href,
          actionLabel: item.actionLabel,
        },
      );
    }
  }

  for (const g of input.recordDetailGaps ?? []) {
    add(
      {
        id: `session:${g.clientId}:${g.sessionId}`,
        scope: "session",
        tier: "documentation",
        clientId: g.clientId,
        clientName: g.clientName,
        occurredAt: g.startedAt,
      },
      {
        kind: "record_details",
        label: "Client or operator details missing",
        href: `/clients/${g.clientId}/sessions/${g.sessionId}`,
        actionLabel: "Review session",
      },
    );
  }

  const entries = [...byId.values()].sort((a, b) => {
    if (a.tier !== b.tier) return a.tier === "preparation" ? -1 : 1;
    const byDate = newerFirst(a.occurredAt, b.occurredAt);
    if (byDate !== 0) return byDate;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const others = input.todo.items.filter(
    (i) =>
      !GROUPED_TODO_KINDS.has(i.kind) &&
      !(input.recordDetailGaps && i.kind === "records_details"),
  );
  const studioItems = others.filter((i) => i.subject.kind !== "client");

  const cards = new Map<string, AttentionClient>();
  const touch = (clientId: string, clientName: string, occurredAt: string | null) => {
    let card = cards.get(clientId);
    if (!card) {
      card = {
        clientId,
        clientName,
        tier: "documentation",
        occurredAt,
        items: [],
        sharesNameWithAnotherClient: false,
      };
      cards.set(clientId, card);
    } else if (newerFirst(occurredAt, card.occurredAt) < 0) {
      card.occurredAt = occurredAt;
    }
    return card;
  };
  for (const e of entries) {
    const card = touch(e.clientId, e.clientName, e.occurredAt);
    if (e.tier === "preparation") card.tier = "preparation";
    for (const issue of e.issues) {
      card.items.push({
        id: `${e.id}:${issue.kind}`,
        kind: issue.kind,
        label: issue.label,
        detail: null,
        href: issue.href,
        actionLabel: issue.actionLabel,
        ...(issue.kind === "intake_review" || issue.kind === "intake_incomplete" ? { stamp: e.occurredAt } : {}),
      });
    }
  }
  for (const item of others) {
    if (item.subject.kind !== "client") continue;
    touch(item.subject.id, item.subject.label, item.occurredAt || null).items.push({
      id: item.id,
      kind: "treatment_memory",
      label: item.reason,
      detail: detailWithoutRepeats(item.reason, item.detail),
      href: item.action.href,
      actionLabel: item.action.label,
      stamp: item.state || item.occurredAt || null,
    });
  }
  for (const u of input.unpaid ?? []) {
    touch(u.clientId, u.clientName, u.endsAt).items.push({
      id: `unpaid:${u.appointmentId}`,
      kind: "unpaid",
      label: "Appointment finished, payment outstanding",
      detail: null,
      href: `/calendar/${u.appointmentId}`,
      actionLabel: "Open appointment",
      balance: u.balance,
    });
  }
  for (const r of input.reversals ?? []) {
    touch(r.clientId, r.clientName, r.at).items.push({
      id: `reversal_payer:${r.refundId}`,
      kind: "reversal_payer",
      label: "Money returned: decide who owes it",
      detail: `${formatMoney(r.amountCents, parsePaymentCurrency(r.currency))} was returned and the payer is not recorded. The client's balance does not change until you decide.`,
      href: `/calendar/${r.appointmentId}`,
      actionLabel: "Reconcile",
    });
  }
  const rank = (c: AttentionClient) =>
    c.tier === "preparation" ? 0 : cardHasReaction(c) ? 1 : 2;
  const clients = [...cards.values()].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    const byDate = newerFirst(a.occurredAt, b.occurredAt);
    if (byDate !== 0) return byDate;
    return a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0;
  });
  const idsByName = new Map<string, Set<string>>();
  for (const c of clients) {
    const key = c.clientName.trim().toLocaleLowerCase();
    (idsByName.get(key) ?? idsByName.set(key, new Set()).get(key)!).add(c.clientId);
  }
  for (const c of clients) {
    c.sharesNameWithAnotherClient =
      (idsByName.get(c.clientName.trim().toLocaleLowerCase())?.size ?? 0) > 1;
  }

  return {
    clients,
    studioItems,
    itemCount:
      clients.reduce((n, c) => n + c.items.length, 0) + studioItems.length,
    entries,
    issueCount: entries.reduce((n, e) => n + e.issues.length, 0),
    others,
    unavailableChecks: [...(input.unavailableChecks ?? [])],
    detailsWindow: input.detailsWindow ?? null,
    notReturnedCount:
      Math.max(0, (input.assistant.allTotal ?? allItems.length) - allItems.length) +
      Math.max(0, input.treatmentMemoryNotReturned ?? 0),
  };
}
