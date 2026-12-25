import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { parseOfferMonths, type AgreedPrice } from "./agreed-price";
import { parsePlanKey } from "./plans";

// Constraint: a failed read shows the plan's price, and the checkout then refuses the difference.
export async function readStudioOffer(studioId: string): Promise<AgreedPrice | null> {
  let reason: string;
  try {
    const { data, error } = await createAdminClient().from("hone_studio_agreements").select("plan, offer_months, accepted_at")
      .eq("studio_id", studioId).eq("state", "accepted").eq("arrangement", "one_dollar").maybeSingle();
    if (error?.code === "42703") return null;
    if (!error && !data) return null;
    const plan = parsePlanKey(data?.plan);
    const months = parseOfferMonths(data?.offer_months);
    if (!error && plan && months !== undefined && typeof data?.accepted_at === "string") return { plan, months, acceptedAt: data.accepted_at };
    reason = error ? dbErrorCode(error) : "unreadable";
  } catch (error) {
    reason = thrownErrorClass(error);
  }
  console.error(JSON.stringify({ event: "studio_offer_read_failed", reason, timestamp: new Date().toISOString() }));
  return null;
}
