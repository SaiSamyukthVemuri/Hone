import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { admitBatchItem, claimItems, replaceInvitation, settleItem } from "@/lib/waitlist/over-invite-port";
import { deliverIssued } from "@/lib/waitlist/over-invite-deliver";
import type { Reader } from "@/lib/waitlist/over-invite-shown";
import { RETRY_CLICK_MAX } from "@/lib/waitlist/over-invite-progress";
import type { ClaimMode, ClaimedItem } from "@/lib/waitlist/over-invite-port";
import { DEFAULT_LIMITS, ITEM_BUDGET_MS, SPACING_MS, runBatchChunk, type DeliveryState, type ItemOutcome, type SendCheck, type WorkerDeps } from "@/lib/waitlist/over-invite-worker";
import { retryDeliveries, type RetryKind, type RetryOutcome } from "@/lib/waitlist/over-invite-retry";
import { OPENING_CHECK_BUDGET_MS, checkOpening } from "@/lib/waitlist/batch-send-check";
import { liveOpeningIo } from "@/lib/waitlist/batch-send-check-live";
export const OVER_INVITE_CRON_BUDGET_MS = 40_000;

const realSetTimeout = globalThis.setTimeout;
const sleepFor = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function withItemBudget(p: Promise<DeliveryState>): Promise<DeliveryState> {
  return new Promise((resolve) => {
    const timer = realSetTimeout(() => resolve("unknown"), ITEM_BUDGET_MS);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      () => { clearTimeout(timer); resolve("unknown"); },
    );
  });
}

export { RETRY_CLICK_MAX };

export function liveWorkerDeps(sleep: (ms: number) => Promise<void>, mode: ClaimMode["mode"]): WorkerDeps {
  const db = createAdminClient();
  const io = liveOpeningIo();
  const openings = new Map<string, Promise<SendCheck>>();
  const opening = (item: ClaimedItem): Promise<SendCheck> => {
    const key = [item.studioId, item.serviceId, item.startDate, item.endDate, (item.allowedWeekdays ?? []).join(",")].join("|");
    const known = openings.get(key);
    if (known) return known;
    const p = checkOpening(item, mode, io).then((v) => {
      if (v === "read_failed") openings.delete(key);
      return v;
    });
    openings.set(key, p);
    return p;
  };
  return {
    claim: (limits, claim) => claimItems(db, { ...limits, claim }),
    admit: (item) => admitBatchItem(db, item, null),
    settle: (target, outcome, reason, expected, invitationId) => settleItem(db, target, outcome, reason, expected ?? null, invitationId ?? null),
    deliver: (issued, entryId, item) => withItemBudget(deliverIssued(item.studioId, issued, entryId)),
    mayStillSend: opening,
    sleep,
  };
}

export type RoundsSummary = { rounds: number; claimed: number; sent: number; skipped: number; failed: number; budgetSpent: boolean };

export async function runRounds(opts: { budgetMs: number; mode: ClaimMode; deps?: WorkerDeps; now?: () => number }): Promise<RoundsSummary> {
  const deps = opts.deps ?? liveWorkerDeps(sleepFor, opts.mode?.mode);
  const now = opts.now ?? Date.now;
  const t0 = now();
  const outcomes: ItemOutcome[] = [];
  let rounds = 0;
  let claimed = 0;
  let budgetSpent = false;
  const perItemMs = SPACING_MS + ITEM_BUDGET_MS + (opts.mode?.mode === "background" ? OPENING_CHECK_BUDGET_MS : 0);
  for (;;) {
    const room = Math.floor((opts.budgetMs - (now() - t0)) / perItemMs);
    const take = Math.min(DEFAULT_LIMITS.total, room);
    if (take < 1 || now() - t0 >= opts.budgetMs) {
      budgetSpent = true;
      break;
    }
    const r = await runBatchChunk(deps, { ...DEFAULT_LIMITS, perStudio: take, total: take }, opts.mode);
    if (!r.ok) break;
    rounds += 1;
    if (r.claimed === 0) break;
    claimed += r.claimed;
    outcomes.push(...r.outcomes);
  }
  const count = (s: ItemOutcome["status"]) => outcomes.filter((o) => o.status === s).length;
  return { rounds, claimed, sent: count("sent"), skipped: count("skipped"), failed: count("failed"), budgetSpent };
}

export async function retryByKind(
  kind: RetryKind,
  studioId: string,
  actorUserId: string,
  targets: readonly { entryId: string; itemId: string }[],
  reader: Reader,
): Promise<RetryOutcome[]> {
  const db = createAdminClient();
  return retryDeliveries(
    {
      kind,
      stillRetryable: async ({ itemId }) => {
        const { data } = await reader.from("waitlist_invitation_batch_items").select("state,reason_class,invitation_id").eq("studio_id", studioId).eq("id", itemId).maybeSingle();
        const row = data as { state?: string; reason_class?: string | null; invitation_id?: string | null } | null;
        if (!row || typeof row.state !== "string") return null;
        const ok =
          kind === "refused"
            ? row.state === "failed" && row.reason_class === "delivery_refused"
            : row.state === "unknown" || (row.state === "failed" && row.reason_class === "delivery_unknown");
        return ok ? { state: row.state, invitationId: typeof row.invitation_id === "string" ? row.invitation_id : null } : null;
      },
      replace: (entryId, expectedInvitationId) => replaceInvitation(db, { studioId, actorUserId, entryId, expectedInvitationId }),
      deliver: (issued, entryId) => withItemBudget(deliverIssued(studioId, issued, entryId, reader)),
      settle: (target, outcome, reason, expected, invitationId) => settleItem(db, target, outcome, reason, expected ?? null, invitationId ?? null),
      sleep: sleepFor,
    },
    targets.slice(0, RETRY_CLICK_MAX).map((t) => ({ ...t, studioId })),
  );
}

export { SPACING_MS };
