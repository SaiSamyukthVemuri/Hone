import type { IntakeAwaitingReview } from "./intakes-awaiting-review";
import type { MissingRecordsAssistant } from "./missing-records-assistant";
import type { DashboardTodo, DashboardTodoItem } from "./todo-model";
import { localDateString } from "@/lib/booking/tz";
import {
  clientDetailHref,
  visitDetailHref,
  type ClientDetailField,
  type RecordDetailGap,
  type UnreadDetail,
  type VisitDetailField,
} from "@/lib/record-keeping/detail-gaps";
import { practitionerIntakeReviewHref } from "./today-intake";
import { cardHasReaction } from "./attention-card";

export const CHECK_UNAVAILABLE = "unavailable" as const;

export type AttentionIssueKind =
  | "intake_review"
  | "intake_incomplete"
  | "unfinished"
  | "charting"
  | "chart_open"
  | "aftercare"
  | "probe_lot"
  | "record_details";

export type AttentionIssue = {
  kind: AttentionIssueKind;
  label: string;
  detail?: string;
  href: string;
  actionLabel: string;
};

export type AttentionEntry = {
  id: string;
  scope: "intake" | "session" | "appointment" | "client";
  tier: "preparation" | "documentation";
  clientId: string;
  clientName: string;
  occurredAt: string | null;
  issues: AttentionIssue[];
};

export type AttentionItemKind = AttentionIssueKind | "treatment_memory" | "unpaid";

export type UnpaidVisit = {
  appointmentId: string;
  clientId: string;
  clientName: string;
  endsAt: string;
  balance: { kind: "owed" | "unavailable" };
  secondPaymentBlocked?: boolean;
};

export type AttentionItem = {
  id: string;
  kind: AttentionItemKind;
  label: string;
  detail: string | null;
  href: string;
  actionLabel: string;
  stamp?: string | null;
  checkoutAppointmentId?: string;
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

export type VisitClock = { timezone: string; todayLocal: string };

const CLIENT_DETAIL_WORDS: Record<ClientDetailField, string> = {
  date_of_birth: "date of birth",
  phone: "phone number",
  email: "email address",
  address: "address",
};

const VISIT_DETAIL_WORDS: Record<VisitDetailField, string> = {
  practitioner: "practitioner",
  treatment_area: "treatment area",
};

const UNREAD_DETAIL_WORDS: Record<UnreadDetail, string> = {
  client: "client details",
  practitioner: "the practitioner",
};

function joinWords(words: ReadonlyArray<string>): string {
  return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function visitDay(startedAt: string, clock: VisitClock): string {
  const at = new Date(startedAt);
  const thisYear = localDateString(at, clock.timezone).slice(0, 4) === clock.todayLocal.slice(0, 4);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: clock.timezone,
    month: "long",
    day: "numeric",
    ...(thisYear ? {} : { year: "numeric" }),
  }).format(at);
}

function visitDetailsIssue(gap: RecordDetailGap, clock: VisitClock): AttentionIssue {
  const day = visitDay(gap.startedAt, clock);
  const openVisit = {
    kind: "record_details" as const,
    href: `/clients/${gap.clientId}/sessions/${gap.sessionId}`,
    actionLabel: "Open visit",
  };
  const unread = gap.unread.length > 0 ? `Could not check ${joinWords(gap.unread.map((u) => UNREAD_DETAIL_WORDS[u]))}` : null;
  const first = gap.missingOnVisit[0];
  if (!first) return { ...openVisit, label: `${unread} for ${day} visit.` };
  const onlyArea = first === "treatment_area";
  const label = onlyArea
    ? `Treatment area missing from ${day} visit.`
    : `Missing ${joinWords(gap.missingOnVisit.map((f) => VISIT_DETAIL_WORDS[f]))} for ${day} visit.`;
  if (gap.readOnly) return { ...openVisit, label, detail: "This is an archived record, so it cannot be changed." };
  return {
    kind: "record_details",
    label,
    ...(unread ? { detail: `${unread}.` } : {}),
    href: visitDetailHref(gap.clientId, gap.sessionId, first),
    actionLabel: onlyArea ? "Add treatment area" : "Complete treatment record",
  };
}

export function buildNeedsAttention(input: {
  assistant: MissingRecordsAssistant;
  intakesAwaitingReview: ReadonlyArray<IntakeAwaitingReview>;
  todo: DashboardTodo;
  unavailableChecks?: ReadonlyArray<string>;
  upcomingVisitClientIds?: ReadonlySet<string>;
  detailsWindow?: number | null;
  treatmentMemoryNotReturned?: number;
  unpaid?: ReadonlyArray<UnpaidVisit>;
} & (
  | { recordDetailGaps?: undefined; visitClock?: undefined }
  | { recordDetailGaps?: ReadonlyArray<RecordDetailGap>; visitClock: VisitClock }
)): NeedsAttention {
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
      (item.type === "aftercare" || item.type === "probe_lot" || item.type === "chart_open") &&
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

  const profilesListed = new Set<string>();
  const gaps = [...(input.recordDetailGaps ?? [])].sort((a, b) => newerFirst(a.startedAt, b.startedAt));
  for (const g of gaps) {
    const about = {
      tier: "documentation" as const,
      clientId: g.clientId,
      clientName: g.clientName,
      occurredAt: g.startedAt,
    };
    const [firstOnClient] = g.missingOnClient;
    if (firstOnClient && !profilesListed.has(g.clientId)) {
      profilesListed.add(g.clientId);
      add(
        { ...about, id: `client:${g.clientId}:${g.missingOnClient.join(".")}`, scope: "client" },
        {
          kind: "record_details",
          label: `Missing ${joinWords(g.missingOnClient.map((f) => CLIENT_DETAIL_WORDS[f]))}.`,
          href: clientDetailHref(g.clientId, firstOnClient),
          actionLabel: "Complete client details",
        },
      );
    }
    if (input.visitClock && (g.missingOnVisit.length > 0 || g.unread.length > 0)) {
      add(
        { ...about, id: `session:${g.clientId}:${g.sessionId}`, scope: "session" },
        visitDetailsIssue(g, input.visitClock),
      );
    }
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
        detail: issue.detail ?? null,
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
  // Security: clients can see this screen. The item says a visit is not fully paid and never how much is owed.
  for (const u of input.unpaid ?? []) {
    touch(u.clientId, u.clientName, u.endsAt).items.push({
      id: `unpaid:${u.appointmentId}`,
      kind: "unpaid",
      label: u.balance.kind === "owed" ? "Visit not fully paid" : "Payment could not be checked",
      detail: null,
      href: `/calendar/${u.appointmentId}`,
      ...(u.secondPaymentBlocked ? { actionLabel: "Open appointment" } : { actionLabel: "Collect", checkoutAppointmentId: u.appointmentId }),
      stamp: u.balance.kind === "owed" ? "owed" : null,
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
