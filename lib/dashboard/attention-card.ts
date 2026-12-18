import type { AttentionClient } from "./needs-attention-model";

export function cardHasReaction(card: Pick<AttentionClient, "items">): boolean {
  return card.items.some((i) => i.kind === "treatment_memory");
}
