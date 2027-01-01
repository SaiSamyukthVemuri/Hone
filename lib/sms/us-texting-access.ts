import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NumberPlan } from "./number-plan";
import { readUsTextingEntitlement, type UsTextingEntitlement } from "./us-texting-entitlement";

export const fundedUsStudio = (decision: UsTextingEntitlement): decision is "paid" | "sponsored" =>
  decision === "paid" || decision === "sponsored";

type Stage = "setup" | "purchase" | "correction" | "filing";

// Security: only server-issued handles bind an owner to a studio. Recheck before each external effect.
export type UsSetupAccess = Readonly<{
  operation: "setup" | "correction";
  studioId: string;
  ownerUserId: string;
  recheck: (stage: Stage) => Promise<NumberPlan>;
}>;

const issued = new WeakSet<UsSetupAccess>();

export function matchesUsSetup(access: UsSetupAccess, studioId: string, ownerUserId: string | undefined): boolean {
  return issued.has(access) && access.operation === "setup" && access.studioId === studioId && access.ownerUserId === ownerUserId;
}

export type UsOwnerAccess =
  | { kind: "legacy" }
  | { kind: "managed"; access: UsSetupAccess }
  | { kind: "denied"; reason: UsTextingEntitlement };

export async function usOwnerAccess(
  admin: SupabaseClient,
  studioId: string,
  ownerUserId: string,
  stage: "setup" | "correction",
): Promise<UsOwnerAccess> {
  const decision = await readUsTextingEntitlement(admin, studioId, stage, ownerUserId);
  if (decision === "legacy") return { kind: "legacy" };
  if (!fundedUsStudio(decision)) return { kind: "denied", reason: decision };
  const access: UsSetupAccess = Object.freeze({
    operation: stage,
    studioId,
    ownerUserId,
    async recheck(next: Stage): Promise<NumberPlan> {
      // Constraint: a correction authority can never turn into provisioning.
      if ((stage === "setup") !== (next === "setup" || next === "purchase")) return "no_plan";
      const result = await readUsTextingEntitlement(admin, studioId, next, ownerUserId);
      if (fundedUsStudio(result)) return "ok";
      return result === "unreadable" || result === "legacy" ? "unreadable" : "no_plan";
    },
  });
  issued.add(access);
  return { kind: "managed", access };
}
