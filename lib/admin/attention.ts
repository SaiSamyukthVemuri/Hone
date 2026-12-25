import type { MessageState } from "@/lib/commercial/agreement";
import type { ReminderSchedulerStatus } from "@/lib/cron/reminder-heartbeat";
import type { HeldPurchase } from "./console-reads";
import { SOON_DAYS } from "./lifecycle";
import type { StudioRecord } from "./studios";
import { countText } from "./business/format";

export type AttentionTone = "danger" | "warning" | "info";
export type Attention = { key: string; kind?: string; tone: AttentionTone; title: string; facts: { text: string; at?: string }[]; href: string };
export type AttentionInput = {
  studios: readonly StudioRecord[];
  held: HeldPurchase[] | null;
  invitationMail: Map<string, MessageState> | null;
  unsentEndings: string[] | null;
  alerts: { critical: number; warning: number } | null;
  stuckPayments: number | null;
  scheduler: Pick<ReminderSchedulerStatus, "status" | "lastSuccessAt">;
  demoRequests: number | null;
  failedLeadAlerts: number | null;
  leadEmailsOff: boolean;
  textingRequests: number | null;
};

const DAY = 86_400_000;
const INVITATION_LAPSES_IN = 3 * DAY;
const RANK: Record<AttentionTone, number> = { danger: 0, warning: 1, info: 2 };
const MAIL: Partial<Record<MessageState, { tone: AttentionTone; text: string }>> = {
  bounced: { tone: "danger", text: "The invitation email bounced" },
  failed: { tone: "danger", text: "The invitation email was not sent" },
  uncertain: { tone: "warning", text: "The invitation email may not have arrived" },
};
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function studioAttention(s: StudioRecord, input: AttentionInput, now: number): Attention[] {
  const item = (what: string, tone: AttentionTone, facts: Attention["facts"]): Attention => ({ key: what + s.id, kind: what, tone, title: s.name, facts, href: `/admin/studios/${s.id}` });
  const list: Attention[] = [];
  const sub = s.subscription !== "unknown" && s.subscription?.decides ? s.subscription : null;
  if (sub?.unpaidSince && (sub.status === "past_due" || sub.status === "paused")) {
    const failed = { text: "Payment failed", at: sub.unpaidSince };
    const stops = new Date(Date.parse(sub.unpaidSince) + 7 * DAY).toISOString();
    list.push(sub.status === "paused" ? item("unpaid", "danger", [failed, { text: "New bookings stopped", at: stops }]) : item("unpaid", "warning", [failed, { text: "New bookings stop", at: stops }]));
  }
  if (s.lifecycle.key === "ending" && s.lifecycle.stopsAt && Date.parse(s.lifecycle.stopsAt) - now <= SOON_DAYS * DAY) {
    list.push(item("ending", "warning", [{ text: "Access ends", at: s.lifecycle.stopsAt }]));
  }
  if (s.lifecycle.key === "ended" && s.lifecycle.stopsAt && now - Date.parse(s.lifecycle.stopsAt) <= SOON_DAYS * DAY) {
    list.push(item("ended", "warning", [{ text: "Access ended, new bookings stopped", at: s.lifecycle.stopsAt }]));
  }
  if (input.unsentEndings?.includes(s.id)) list.push(item("notice", "warning", [{ text: "The notice that access ends was not sent" }]));
  if (s.joined) return list;
  const mail = s.invitedUntil ? MAIL[input.invitationMail?.get(s.id) ?? "sent"] : undefined;
  if (mail) list.push(item("mail", mail.tone, [{ text: mail.text }]));
  else if (s.invitedUntil && Date.parse(s.invitedUntil) - now <= INVITATION_LAPSES_IN) list.push(item("lapses", "warning", [{ text: "Not accepted yet, invitation ends", at: s.invitedUntil }]));
  if (s.invitationEndedAt && now - Date.parse(s.invitationEndedAt) <= SOON_DAYS * DAY) list.push(item("lapsed", "warning", [{ text: "Invitation ended without an answer", at: s.invitationEndedAt }]));
  return list;
}

// Constraint: an unread source adds nothing here; the caller names it.
export function attentionList(input: AttentionInput, now: number): Attention[] {
  const { held, alerts, stuckPayments, scheduler, demoRequests, failedLeadAlerts, leadEmailsOff, textingRequests } = input;
  const list: Attention[] = (held ?? []).map((h) => ({
    key: "held" + h.id, kind: "held", tone: "danger", title: h.studioName, facts: [{ text: "Paid, but on hold without a studio", at: h.heldAt }], href: "/admin/subscriptions#held",
  }));
  if (stuckPayments) list.push({ key: "stuck", tone: "danger", title: count(stuckPayments, "client payment without an answer", "client payments without an answer"), facts: [{ text: "Compare with Stripe" }], href: "/admin/payments/manual-review" });
  if (alerts?.critical) list.push({ key: "critical", tone: "danger", title: count(alerts.critical, "critical alert", "critical alerts"), facts: [], href: "/admin/ops-alerts" });
  if (scheduler.status !== "healthy") {
    const late = scheduler.status === "degraded";
    list.push({ key: "reminders", tone: late ? "warning" : "danger", title: late ? "Reminders go out late" : "Reminders may not go out", facts: [scheduler.lastSuccessAt ? { text: "Last run", at: scheduler.lastSuccessAt } : { text: "No run recorded" }], href: "/admin/ops-alerts" });
  }
  for (const studio of input.studios) list.push(...studioAttention(studio, input, now));
  if (alerts?.warning) list.push({ key: "warnings", tone: "warning", title: count(alerts.warning, "warning", "warnings"), facts: [], href: "/admin/ops-alerts" });
  if (leadEmailsOff) list.push({ key: "lead-mail-off", tone: "warning", title: "Emails about new leads are not being sent", facts: [], href: "/admin/leads#lead-alerts" });
  if (failedLeadAlerts) list.push({ key: "lead-mail", tone: "warning", title: count(failedLeadAlerts, "email about a new lead failed", "emails about new leads failed"), facts: [], href: "/admin/leads#lead-alerts" });
  if (textingRequests) list.push({ key: "texting", tone: "info", title: count(textingRequests, "studio waits for texting", "studios wait for texting"), facts: [], href: "/admin/texting-requests" });
  if (demoRequests) list.push({ key: "demo", tone: "info", title: count(demoRequests, "demo request to answer", "demo requests to answer"), facts: [], href: "/admin/leads#demo-requests" });
  return list.sort((a, b) => RANK[a.tone] - RANK[b.tone]);
}

export type AttentionRow = { key: string; tone: AttentionTone; title: string; detail: string; action: string; href: string };
const GROUP: Record<string, { title: string; one: string; many: string; action: string; href: string }> = {
  held: { title: "Paid, but on hold", one: "purchase without a studio", many: "purchases without a studio", action: "Settle payments", href: "/admin/subscriptions#held" },
  unpaid: { title: "Payments past due", one: "studio", many: "studios", action: "Review billing", href: "/admin/subscriptions?show=past_due" },
  ending: { title: "Access ending", one: "studio loses access within two weeks", many: "studios lose access within two weeks", action: "View studios", href: "/admin/studios?status=ending" },
  ended: { title: "Access ended", one: "studio lost access in the last two weeks", many: "studios lost access in the last two weeks", action: "View studios", href: "/admin/studios?status=ended" },
  notice: { title: "Ending notices not sent", one: "owner was not told", many: "owners were not told", action: "View studios", href: "/admin/studios?status=ending" },
  mail: { title: "Invitation emails failed", one: "owner may not have the invitation", many: "owners may not have the invitation", action: "View invitations", href: "/admin/onboarding" },
  lapses: { title: "Invitations expiring", one: "owner has three days or less", many: "owners have three days or less", action: "View invitations", href: "/admin/onboarding" },
  lapsed: { title: "Invitations expired", one: "owner did not answer", many: "owners did not answer", action: "View invitations", href: "/admin/onboarding" },
};
export function attentionRows(list: readonly Attention[], owed: string | null = null): AttentionRow[] {
  const groups = Map.groupBy(list, (item) => Object.keys(GROUP).find((kind) => item.kind === kind) ?? item.key);
  return [...groups].map(([key, items]): AttentionRow => {
    const tone = items.reduce<AttentionTone>((worst, item) => (RANK[item.tone] < RANK[worst] ? item.tone : worst), "info");
    const group = GROUP[key];
    if (!group) return { key, tone, title: items[0]!.title, detail: items[0]!.facts.map((fact) => fact.text).join(", "), action: "Open", href: items[0]!.href };
    const alone = items.length === 1 ? items[0]! : null;
    const detail = key === "unpaid" ? `${alone?.title ?? countText(items.length, "studio")} ${alone ? "owes" : "owe"} ${owed ?? "Hone"}` : alone?.title ?? countText(items.length, group.one, group.many);
    return { key, tone, title: group.title, detail, action: group.action, href: alone && key !== "unpaid" ? alone.href : group.href };
  });
}
