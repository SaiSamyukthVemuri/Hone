import { isMissingFunction } from "@/lib/auth/invitation-choices";
import { dbErrorCode } from "@/lib/logging/error-class";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { parsePlanKey, type PlanKey } from "@/lib/subscriptions/plans";
import { readStatement, type Statement } from "./statement";

type Base = { studioId: string; studioName: string; invitationId: string };
export type OpenOffer = Base & { status: "open"; agreementId: string; statement: Statement; expiresAt: string; plan: PlanKey | null; paid: boolean };
export type OwnerOffer = OpenOffer | (Base & { status: "accepted" | "expired" | "withdrawn" });

type Client = { rpc: (fn: "my_studio_offers") => PromiseLike<{ data: unknown; error: unknown }> };

export async function readOwnerOffers(supabase: Client): Promise<OwnerOffer[] | null> {
  const { data, error } = await supabase.rpc("my_studio_offers");
  if (error && isMissingFunction(error)) return [];
  if (error || !Array.isArray(data)) {
    console.error(JSON.stringify({ event: "owner_offers_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return null;
  }
  const offers: OwnerOffer[] = [];
  for (const row of data as Record<string, unknown>[]) {
    const { studio_id: studioId, studio_name: studioName, invitation_id: invitationId, status } = row;
    if (typeof studioId !== "string" || !STUDIO_ID_SHAPE.test(studioId) || typeof studioName !== "string" || typeof invitationId !== "string") return null;
    const base = { studioId, studioName, invitationId };
    if (status === "accepted" || status === "expired" || status === "withdrawn") offers.push({ ...base, status });
    else {
      const statement = readStatement(row.statement);
      if (status !== "open" || !statement || typeof row.agreement_id !== "string" || typeof row.expires_at !== "string") return null;
      offers.push({ ...base, status, statement, agreementId: row.agreement_id, expiresAt: row.expires_at, plan: parsePlanKey(row.plan), paid: row.paid === true });
    }
  }
  return offers;
}
