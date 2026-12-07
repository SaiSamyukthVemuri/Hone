import { isMaterialChange, type OverInvitePreview } from "./over-invite-preview";

export const REAL_GUARD_CODES = ["consent_missing", "duplicate", "entry_status", "not_found"] as const;
export type RealGuardCode = (typeof REAL_GUARD_CODES)[number];
const GUARDS = new Set<string>(REAL_GUARD_CODES);

export type SendOutcome =
  | { kind: "sent" }
  | { kind: "refused"; code: string }
  | { kind: "failed"; systemic?: boolean };

export type ItemResult =
  | { entryId: string; status: "pending" }
  | { entryId: string; status: "sent" }
  | { entryId: string; status: "skipped"; code: RealGuardCode }
  | { entryId: string; status: "failed"; detail: "refused_unexpectedly" | "delivery" };

export function canConfirmOverInvite(selectedCount: number): boolean {
  return Number.isInteger(selectedCount) && selectedCount >= 1;
}

export function recheckBeforeSend(
  shown: Pick<OverInvitePreview, "fit" | "active" | "extra">,
  fresh: Pick<OverInvitePreview, "fit" | "active" | "extra">,
): "send" | "reconfirm" {
  return isMaterialChange(shown, fresh) ? "reconfirm" : "send";
}

export const DEFAULT_CHUNK = 25;
export const DEFAULT_SPACING_MS = 500;

export async function runInviteBatch(input: {
  entryIds: readonly string[];
  send: (entryId: string) => Promise<SendOutcome>;
  sleep?: (ms: number) => Promise<void>;
  chunkSize?: number;
  spacingMs?: number;
  previous?: readonly ItemResult[];
}): Promise<{ results: ItemResult[]; paused: boolean; more: boolean }> {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const spacing = input.spacingMs ?? DEFAULT_SPACING_MS;
  const requested = input.chunkSize ?? DEFAULT_CHUNK;
  const chunk = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : DEFAULT_CHUNK;
  const prior = new Map<string, ItemResult>();
  for (const r of input.previous ?? []) if (r.status !== "pending") prior.set(r.entryId, r);
  const seen = new Set<string>();
  const ids = input.entryIds.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
  const results: ItemResult[] = [];
  let paused = false;
  let sends = 0;
  for (const entryId of ids) {
    const done = prior.get(entryId);
    if (done) {
      results.push(done);
      continue;
    }
    if (paused || sends >= chunk) {
      results.push({ entryId, status: "pending" });
      continue;
    }
    if (sends > 0) await sleep(spacing);
    sends += 1;
    let out: SendOutcome;
    try {
      out = await input.send(entryId);
    } catch {
      out = { kind: "failed" };
    }
    if (out.kind === "sent") results.push({ entryId, status: "sent" });
    else if (out.kind === "refused" && GUARDS.has(out.code)) results.push({ entryId, status: "skipped", code: out.code as RealGuardCode });
    else if (out.kind === "refused") results.push({ entryId, status: "failed", detail: "refused_unexpectedly" });
    else {
      results.push({ entryId, status: "failed", detail: "delivery" });
      if (out.systemic) paused = true;
    }
  }
  return { results, paused, more: results.some((r) => r.status === "pending") };
}

export function reopenFailed(results: readonly ItemResult[]): ItemResult[] {
  return results.map((r) => (r.status === "failed" ? { entryId: r.entryId, status: "pending" as const } : r));
}

export function retryTargets(results: readonly ItemResult[]): string[] {
  return results.filter((r) => r.status === "failed").map((r) => r.entryId);
}

export function summarize(results: readonly ItemResult[]) {
  const c = { pending: 0, sent: 0, skipped: 0, failed: 0 };
  for (const r of results) c[r.status] += 1;
  return c;
}
