import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { CHARTING_ROLLOUT_KEY } from "@/lib/rollouts/charting-rollout";

export const ALL_CONFIRM_PHRASE = "ALL STUDIOS";
export const ROLLOUT_MODES = ["off", "pilot", "all"] as const;
export type RolloutMode = (typeof ROLLOUT_MODES)[number];
export type Actor = { userId: string; email: string };
export type RolloutRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;

export type RolloutOutcome = { kind: "ok"; value: string } | { kind: "refused" } | { kind: "unknown" };

const REFUSAL_CLASSES = /^(22|23|42|P0)[0-9A-Z]{3}$/;

const defaultRpc: RolloutRpc = (fn, args) => createAdminClient().rpc(fn, args) as unknown as ReturnType<RolloutRpc>;

async function call(rpc: RolloutRpc, fn: string, args: Record<string, unknown>): Promise<RolloutOutcome> {
  try {
    const { data, error } = await rpc(fn, args);
    if (error) return typeof error.code === "string" && REFUSAL_CLASSES.test(error.code) ? { kind: "refused" } : { kind: "unknown" };
    return typeof data === "string" ? { kind: "ok", value: data } : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

export const setRolloutMode = (mode: RolloutMode, actor: Actor, rpc: RolloutRpc = defaultRpc) =>
  call(rpc, "set_platform_rollout_mode", { p_key: CHARTING_ROLLOUT_KEY, p_mode: mode, p_actor_user_id: actor.userId, p_actor_email: actor.email });
export const addPilotStudio = (studioId: string, actor: Actor, rpc: RolloutRpc = defaultRpc) =>
  call(rpc, "add_platform_rollout_studio", { p_key: CHARTING_ROLLOUT_KEY, p_studio: studioId, p_actor_user_id: actor.userId, p_actor_email: actor.email });
export const removePilotStudio = (studioId: string, actor: Actor, rpc: RolloutRpc = defaultRpc) =>
  call(rpc, "remove_platform_rollout_studio", { p_key: CHARTING_ROLLOUT_KEY, p_studio: studioId, p_actor_user_id: actor.userId, p_actor_email: actor.email });
// Split payments pilot enrolment. Only add and remove are exposed: the mode is never set from the app, because moving split_payments off
// 'pilot' is an activation (0394 also refuses 'all' for this key).
export const SPLIT_PAYMENTS_ROLLOUT_KEY = "split_payments";
export const addSplitPaymentsPilotStudio = (studioId: string, actor: Actor, rpc: RolloutRpc = defaultRpc) =>
  call(rpc, "add_platform_rollout_studio", { p_key: SPLIT_PAYMENTS_ROLLOUT_KEY, p_studio: studioId, p_actor_user_id: actor.userId, p_actor_email: actor.email });
export const removeSplitPaymentsPilotStudio = (studioId: string, actor: Actor, rpc: RolloutRpc = defaultRpc) =>
  call(rpc, "remove_platform_rollout_studio", { p_key: SPLIT_PAYMENTS_ROLLOUT_KEY, p_studio: studioId, p_actor_user_id: actor.userId, p_actor_email: actor.email });
export async function logBlockedAttempt(userId: string, action: "platform_rollout_mode_set" | "platform_rollout_studio_added" | "platform_rollout_studio_removed", rpc: RolloutRpc = defaultRpc): Promise<void> {
  try {
    await rpc("log_refused_platform_rollout_attempt", { p_actor_user_id: userId, p_action: action });
  } catch {
  }
}
