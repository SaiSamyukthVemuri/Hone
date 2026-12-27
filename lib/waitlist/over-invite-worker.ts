import type { ClaimMode, ClaimedItem, ClaimOutcome, AdmitOutcome, IssuedInvitation, SettleOutcome, SettleTarget } from "./over-invite-port";

export type DeliveryState = "accepted" | "refused" | "unknown";

export type SendCheck = "sendable" | "not_sendable" | "read_failed" | "opening_expired" | "opening_filled";

export type WorkerDeps = {
  claim: (limits: { perStudio: number; total: number; leaseSeconds: number }, mode: ClaimMode) => Promise<ClaimOutcome>;
  admit: (item: ClaimedItem) => Promise<AdmitOutcome>;
  settle: (target: SettleTarget, outcome: "sent" | "failed" | "unknown" | "skipped", reasonClass: string | null, expectedState?: string | null, expectedInvitationId?: string | null) => Promise<SettleOutcome>;
  deliver: (issued: IssuedInvitation, entryId: string, item: ClaimedItem) => Promise<DeliveryState>;
  mayStillSend: (item: ClaimedItem) => Promise<SendCheck>;
  sleep: (ms: number) => Promise<void>;
};

export type ItemOutcome =
  | { entryId: string; itemId: string; status: "sent" }
  | { entryId: string; itemId: string; status: "skipped"; reason: string }
  | { entryId: string; itemId: string; status: "failed"; reason: "delivery_refused" | "delivery_unknown" | "settle_failed" };

export type ChunkResult = { ok: true; outcomes: ItemOutcome[]; claimed: number } | { ok: false; code: "claim_failed" };

export const SPACING_MS = 500;
export const ITEM_BUDGET_MS = 8_000;
export const DEFAULT_LIMITS = { perStudio: 5, total: 5, leaseSeconds: 120 } as const;

export function reasonFor(result: string): string {
  return /^[a-z_]{1,40}$/.test(result) ? result : "refused";
}

export async function runBatchChunk(
  deps: WorkerDeps,
  limits: { perStudio: number; total: number; leaseSeconds: number } = DEFAULT_LIMITS,
  mode?: ClaimMode,
): Promise<ChunkResult> {
  const m = mode as { mode?: unknown; batchId?: unknown; actorUserId?: unknown } | undefined;
  const validScoped = m?.mode === "scoped" && typeof m.batchId === "string" && m.batchId !== "" && typeof m.actorUserId === "string" && m.actorUserId !== "";
  if (!validScoped && m?.mode !== "background") return { ok: true, outcomes: [], claimed: 0 };
  const claimed = await claimRound(deps, limits, mode as ClaimMode);
  if (!claimed.ok) return { ok: false, code: "claim_failed" };
  if (validScoped) {
    const s = mode as Extract<ClaimMode, { mode: "scoped" }>;
    if (claimed.items.some((i) => i.batchId !== s.batchId || (s.studioId !== undefined && i.studioId !== s.studioId))) return { ok: false, code: "claim_failed" };
  }
  const outcomes: ItemOutcome[] = [];
  let first = true;
  for (const item of claimed.items) {
    if (!first) await deps.sleep(SPACING_MS);
    first = false;
    outcomes.push(await runOne(deps, item));
  }
  return { ok: true, outcomes, claimed: claimed.items.length };
}

async function claimRound(deps: WorkerDeps, limits: { perStudio: number; total: number; leaseSeconds: number }, mode: ClaimMode): Promise<ClaimOutcome> {
  if (mode.mode !== "background") return deps.claim(limits, mode);
  const items: ClaimedItem[] = [];
  for (let pass = 0; pass < limits.total && items.length < limits.total; pass++) {
    const left = limits.total - items.length;
    const got = await deps.claim({ ...limits, perStudio: 1, total: left }, mode);
    if (!got.ok) return items.length > 0 ? { ok: true, items } : got;
    if (got.items.length === 0) break;
    items.push(...got.items);
  }
  return { ok: true, items };
}

async function runOne(deps: WorkerDeps, item: ClaimedItem): Promise<ItemOutcome> {
  const base = { entryId: item.entryId, itemId: item.itemId };
  const target = { itemId: item.itemId, studioId: item.studioId, entryId: item.entryId };
  const skip = async (reason: string): Promise<ItemOutcome> => {
    const s = await deps.settle(target, "skipped", reason);
    return s.ok ? { ...base, status: "skipped", reason } : { ...base, status: "failed", reason: "settle_failed" };
  };

  let may: SendCheck;
  try {
    may = await deps.mayStillSend(item);
  } catch {
    may = "read_failed";
  }
  if (may === "read_failed") return { ...base, status: "failed", reason: "settle_failed" };
  if (may !== "sendable") return skip(may === "not_sendable" ? "entry_not_sendable" : may);

  let admit: AdmitOutcome;
  try {
    admit = await deps.admit(item);
  } catch {
    return { ...base, status: "failed", reason: "settle_failed" };
  }
  if (!admit.ok) return { ...base, status: "failed", reason: "settle_failed" };
  if (admit.result !== "admitted" || !("issued" in admit)) return skip(reasonFor(admit.result));

  let state: DeliveryState;
  try {
    state = await deps.deliver(admit.issued, item.entryId, item);
  } catch {
    state = "unknown";
  }
  if (state === "accepted") {
    const s = await deps.settle(target, "sent", null, null, admit.issued.invitationId);
    if (s.ok && s.result === "state_changed") return { ...base, status: "skipped", reason: "state_changed" };
    return s.ok && s.result === "settled" ? { ...base, status: "sent" } : { ...base, status: "failed", reason: "settle_failed" };
  }
  const reason = state === "refused" ? "delivery_refused" : "delivery_unknown";
  const s = await deps.settle(target, state === "refused" ? "failed" : "unknown", reason, null, admit.issued.invitationId);
  if (s.ok && s.result === "state_changed") return { ...base, status: "skipped", reason: "state_changed" };
  return s.ok && s.result === "settled" ? { ...base, status: "failed", reason } : { ...base, status: "failed", reason: "settle_failed" };
}
