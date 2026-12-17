import type { SupabaseClient } from "@supabase/supabase-js";

export const AUTO_ROUND_ALLOWANCE = 100;

type Rpc = Pick<SupabaseClient, "rpc">;

function resultOf(data: unknown): string | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (typeof row === "string") return row;
  if (row && typeof row === "object" && "result" in row) {
    const r = (row as { result?: unknown }).result;
    return typeof r === "string" ? r : null;
  }
  return null;
}

export type RoundOutcome = "open" | "refused" | "unknown";

export async function tryOpenRound(admin: Rpc, studioId: string, actorUserId: string): Promise<RoundOutcome> {
  const { data, error } = await admin.rpc("open_new_client_waitlist_admission_round", {
    p_studio_id: studioId,
    p_actor_user_id: actorUserId,
    p_allowance: AUTO_ROUND_ALLOWANCE,
  });
  if (error) return "unknown";
  const result = resultOf(data);
  if (result === null) return "unknown";
  return result === "opened" || result === "round_already_open" ? "open" : "refused";
}

export async function ensureOpenRound(admin: Rpc, studioId: string, actorUserId: string): Promise<boolean> {
  return (await tryOpenRound(admin, studioId, actorUserId)) === "open";
}
