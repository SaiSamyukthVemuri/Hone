import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type UsTextingStage = "setup" | "purchase" | "filing" | "correction" | "send" | "launch" | "status";
const decisions = [
  "legacy", "paid", "sponsored", "paused", "out_of_scope", "not_owner", "not_us",
  "account_stopped", "no_plan", "billing_review", "sponsor_expired", "sponsor_revoked", "unreadable",
] as const;
export type UsTextingEntitlement = (typeof decisions)[number];

const stages: ReadonlySet<UsTextingStage> = new Set(["setup", "purchase", "filing", "correction", "send", "launch", "status"]);
const isId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) &&
  id !== "00000000-0000-0000-0000-000000000000";

// Security: only an explicit legacy answer permits the old rules, even if a migration is missing.
export async function readUsTextingEntitlement(
  admin: SupabaseClient,
  studioId: string,
  stage: UsTextingStage,
  ownerUserId: string | null,
): Promise<UsTextingEntitlement> {
  if (!isId(studioId) || !stages.has(stage)) return "unreadable";
  if (stage === "send" || stage === "status" ? ownerUserId !== null : !isId(ownerUserId)) return "not_owner";
  try {
    const { data, error } = await admin.rpc("us_texting_entitlement", {
      p_studio_id: studioId,
      p_stage: stage,
      p_owner_user_id: ownerUserId,
    });
    if (error || typeof data !== "string") return "unreadable";
    return decisions.find((value) => value === data) ?? "unreadable";
  } catch {
    return "unreadable";
  }
}
