import type { IssuedInvitation, ReplaceOutcome, SettleOutcome, SettleTarget } from "./over-invite-port";
import { SPACING_MS, reasonFor, type DeliveryState } from "./over-invite-worker";

export type RetryKind = "refused" | "unknown";
const ENDED_REASONS: ReadonlySet<string> = new Set(["invitation_ended", "invitation_expired"]);
const ORIGINAL_REASON: Record<RetryKind, string> = { refused: "delivery_refused", unknown: "delivery_unknown" };

export type RetryDeps = {
  kind: RetryKind;
  stillRetryable: (target: { itemId: string }) => Promise<{ state: string; invitationId: string | null } | null>;
  replace: (entryId: string, expectedInvitationId: string | null) => Promise<ReplaceOutcome>;
  deliver: (issued: IssuedInvitation, entryId: string) => Promise<DeliveryState>;
  settle: (target: SettleTarget, outcome: "sent" | "failed", reasonClass: string | null, expectedState?: string, expectedInvitationId?: string | null) => Promise<SettleOutcome>;
  sleep: (ms: number) => Promise<void>;
};

export type RetryOutcome =
  | { entryId: string; status: "sent" }
  | { entryId: string; status: "failed"; reason: "delivery_refused" | "delivery_unknown" | "settle_failed" }
  | { entryId: string; status: "skipped"; reason: string };

const inFlight = new Set<string>();

export async function retryDeliveries(deps: RetryDeps, targets: readonly { entryId: string; itemId: string; studioId: string }[]): Promise<RetryOutcome[]> {
  const out: RetryOutcome[] = [];
  let first = true;
  for (const t of targets) {
    if (!first) await deps.sleep(SPACING_MS);
    first = false;
    const target = { itemId: t.itemId, studioId: t.studioId, entryId: t.entryId };
    if (inFlight.has(t.itemId)) {
      out.push({ entryId: t.entryId, status: "skipped", reason: "no_longer_retryable" });
      continue;
    }
    inFlight.add(t.itemId);
    try {
      out.push(await retryOne(deps, target, t.entryId));
    } finally {
      inFlight.delete(t.itemId);
    }
  }
  return out;
}

async function retryOne(deps: RetryDeps, target: SettleTarget, entryId: string): Promise<RetryOutcome> {
  const skipped = (reason: string): RetryOutcome => ({ entryId, status: "skipped", reason });
  let seen: { state: string; invitationId: string | null } | null = null;
  try {
    seen = await deps.stillRetryable({ itemId: target.itemId });
  } catch {
    seen = null;
  }
  if (!seen) return skipped("no_longer_retryable");
  const marked = await deps.settle(target, "failed", "retry_started", seen.state, seen.invitationId);
  if (!marked.ok || marked.result !== "settled") return skipped("no_longer_retryable");

  let rep: ReplaceOutcome;
  try {
    rep = await deps.replace(entryId, seen.invitationId);
  } catch {
    return { entryId, status: "failed", reason: "delivery_unknown" };
  }
  if (!rep.ok || rep.result !== "replaced" || !("issued" in rep)) {
    if (rep.ok && rep.result === "state_changed") return skipped("no_longer_retryable");
    if (!rep.ok) {
      await deps.settle(target, "failed", ORIGINAL_REASON[deps.kind], "failed", seen.invitationId);
      return skipped("replace_unavailable");
    }
    const refusal = reasonFor(rep.result.replace(/:.*/, ""));
    await deps.settle(target, "failed", ENDED_REASONS.has(refusal) ? refusal : "retry_not_possible", "failed", seen.invitationId);
    return skipped(refusal);
  }
  let state: DeliveryState;
  try {
    state = await deps.deliver(rep.issued, entryId);
  } catch {
    state = "unknown";
  }
  if (state === "accepted") {
    const s = await deps.settle(target, "sent", null, undefined, rep.issued.invitationId);
    return s.ok && s.result === "settled" ? { entryId, status: "sent" } : { entryId, status: "failed", reason: "settle_failed" };
  }
  const reason = state === "refused" ? "delivery_refused" : "delivery_unknown";
  const s = await deps.settle(target, "failed", reason, undefined, rep.issued.invitationId);
  return { entryId, status: "failed", reason: s.ok && s.result === "settled" ? reason : "settle_failed" };
}
