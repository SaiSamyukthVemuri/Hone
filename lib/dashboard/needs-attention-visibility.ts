import type { AttentionItem, AttentionClient, NeedsAttention } from "./needs-attention-model";
import type { DashboardTodoItem } from "./todo-model";
import { attentionIdentity, safeToken, type AttentionIdentity } from "./attention-identity";
import { isDismissed, type StoredDismissal } from "./attention-dismissal";

export type DismissedRow = {
  itemKey: string;
  who: string;
  label: string;
  detail: string | null;
  kind: AttentionItem["kind"] | "studio";
  href: string;
  actionLabel: string;
};

export function itemIdentity(item: AttentionItem): AttentionIdentity | null {
  if (item.kind === "unpaid" && !item.stamp) return null;
  const id = attentionIdentity(item, item.stamp);
  return id.instanceToken === "unstamped" ? null : id;
}

export function studioIdentity(item: DashboardTodoItem): AttentionIdentity | null {
  const stamp = item.kind === "supply_expiry" ? item.occurredAt : (item.state ?? null);
  const raw = typeof stamp === "string" ? stamp.trim() : "";
  return raw === "" ? null : { itemKey: item.id, instanceToken: safeToken(raw) };
}

function hidden(item: AttentionItem, dismissals: ReadonlyArray<StoredDismissal>, hiddenUnpaidKeys: ReadonlySet<string>): boolean {
  if (item.kind === "unpaid") return hiddenUnpaidKeys.has(item.id);
  const id = itemIdentity(item);
  return id !== null && isDismissed(id, dismissals);
}

export function applyDismissals(
  needs: NeedsAttention,
  dismissals: ReadonlyArray<StoredDismissal>,
  hiddenUnpaidKeys: ReadonlySet<string>,
): { shown: NeedsAttention; dismissed: DismissedRow[] } {
  const dismissed: DismissedRow[] = [];
  const clients: AttentionClient[] = [];
  for (const card of needs.clients) {
    const keep: AttentionItem[] = [];
    for (const item of card.items) {
      if (hidden(item, dismissals, hiddenUnpaidKeys)) {
        dismissed.push({
          itemKey: item.id,
          who: card.clientName,
          label: item.label,
          detail: item.detail,
          kind: item.kind,
          href: item.href,
          actionLabel: item.checkoutAppointmentId ? "Open appointment" : item.actionLabel,
        });
      } else keep.push(item);
    }
    if (keep.length > 0) clients.push({ ...card, items: keep });
  }
  const studioItems: DashboardTodoItem[] = [];
  for (const item of needs.studioItems) {
    const id = studioIdentity(item);
    if (id !== null && isDismissed(id, dismissals)) {
      dismissed.push({
        itemKey: id.itemKey,
        who: item.subject.label,
        label: item.reason,
        detail: item.detail,
        kind: "studio",
        href: item.action.href,
        actionLabel: item.action.label,
      });
    } else studioItems.push(item);
  }
  const idsByName = new Map<string, Set<string>>();
  for (const c of clients) {
    const k = c.clientName.trim().toLocaleLowerCase();
    (idsByName.get(k) ?? idsByName.set(k, new Set()).get(k)!).add(c.clientId);
  }
  const named = clients.map((c) => ({ ...c, sharesNameWithAnotherClient: (idsByName.get(c.clientName.trim().toLocaleLowerCase())?.size ?? 0) > 1 }));
  return {
    shown: {
      ...needs,
      clients: named,
      studioItems,
      itemCount: named.reduce((n, c) => n + c.items.length, 0) + studioItems.length,
    },
    dismissed,
  };
}

export function headingCount(needs: NeedsAttention): { clients: number; items: number } {
  return { clients: needs.clients.length, items: needs.itemCount };
}

const STUDIO_REMINDER_KEY = /^(?:[a-z]+_setup:studio|no_services:studio|supply_expiry:[A-Za-z0-9_.-]+|disinfectant_due:[A-Za-z0-9_.-]+)$/;
export const RESOLVED_CLEAR_CAP = 25;

export function resolvedStudioDismissalKeys(
  needs: NeedsAttention,
  dismissals: ReadonlyArray<StoredDismissal>,
  options: { suppliesMayBeCapped?: boolean; disinfectantsMayBeCapped?: boolean } = {},
): string[] {
  if (needs.unavailableChecks.length > 0 || needs.notReturnedCount > 0) return [];
  const live = new Set(needs.studioItems.map((i) => i.id));
  const keys = new Set<string>();
  for (const d of dismissals) {
    if (!STUDIO_REMINDER_KEY.test(d.itemKey) || live.has(d.itemKey)) continue;
    if (options.suppliesMayBeCapped && d.itemKey.startsWith("supply_expiry:")) continue;
    if (options.disinfectantsMayBeCapped && d.itemKey.startsWith("disinfectant_due:")) continue;
    keys.add(d.itemKey);
  }
  return [...keys].sort().slice(0, RESOLVED_CLEAR_CAP);
}
