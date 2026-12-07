import type { AttentionItem, AttentionItemKind } from "./needs-attention-model";

export type AttentionIdentity = { itemKey: string; instanceToken: string };

const STAMPED: ReadonlySet<AttentionItemKind | string> = new Set([
  "intake_review",
  "intake_incomplete",
  "treatment_memory",
]);

export function safeToken(raw: string): string {
  return raw.replace(/[^A-Za-z0-9:_.-]/g, "_").slice(0, 200);
}

export function attentionItemKey(item: Pick<AttentionItem, "id">): string {
  return item.id;
}

export function attentionInstanceToken(
  item: Pick<AttentionItem, "kind">,
  stamp: string | null | undefined,
): string {
  if (!STAMPED.has(item.kind)) return "1";
  const s = typeof stamp === "string" ? stamp.trim() : "";
  return s === "" ? "unstamped" : safeToken(s);
}

export function attentionIdentity(
  item: Pick<AttentionItem, "id" | "kind">,
  stamp: string | null | undefined,
): AttentionIdentity {
  return { itemKey: attentionItemKey(item), instanceToken: attentionInstanceToken(item, stamp) };
}

export function unpaidItemKey(appointmentId: string): string {
  return `unpaid:${appointmentId}`;
}
