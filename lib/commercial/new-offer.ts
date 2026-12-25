import "server-only";
import { cache } from "react";
import { isMissingFunction } from "@/lib/auth/invitation-choices";
import { createClient } from "@/lib/supabase/server";
import { parsePlanKey, type PlanKey } from "@/lib/subscriptions/plans";
import { readStatement, type Statement } from "./statement";

export type OwnerNewOffer = {
  offer: { agreementId: string; statement: Statement; plan: PlanKey; paid: boolean } | null;
  agreed: { plan: PlanKey; headline: string } | null;
  running: boolean;
};
const NOTHING: OwnerNewOffer = { offer: null, agreed: null, running: false };

export const readNewOffer = cache(async (studioId: string): Promise<OwnerNewOffer> => {
  const { data, error } = await (await createClient()).rpc("my_new_offer", { p_studio: studioId });
  if (error && isMissingFunction(error)) return NOTHING;
  if (error) throw new Error("Could not load the studio's new offer.");
  const row = data as { offer?: Record<string, unknown> | null; agreed?: Record<string, unknown> | null; running?: unknown } | null;
  if (!row) return NOTHING;
  const plan = parsePlanKey(row.offer?.plan), statement = readStatement(row.offer?.statement);
  if (row.offer && (!plan || !statement || typeof row.offer.agreement_id !== "string")) throw new Error("The studio's new offer is unreadable.");
  const agreedPlan = parsePlanKey(row.agreed?.plan);
  return {
    offer: row.offer && plan && statement ? { agreementId: String(row.offer.agreement_id), statement, plan, paid: row.offer.paid === true } : null,
    agreed: agreedPlan && typeof row.agreed?.headline === "string" ? { plan: agreedPlan, headline: row.agreed.headline } : null,
    running: row.running === true,
  };
});
