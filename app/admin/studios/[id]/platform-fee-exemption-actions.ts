"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { logAdminAction, type AdminActionOutcome } from "@/lib/audit/admin-actions";
import { dbErrorCode } from "@/lib/logging/error-class";

export type PlatformFeeExemptionResult = { ok: true } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_SAVED = "That did not work. Nothing was changed. Try again.";

export async function setPlatformFeeExemptionAction(input: { studioId: string; exempt: boolean; reason: string }): Promise<PlatformFeeExemptionResult> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const studioId = typeof input?.studioId === "string" && UUID.test(input.studioId) ? input.studioId : null;
  const log = (outcome: AdminActionOutcome, result?: string) => logAdminAction({
    actorUserId: user?.id ?? null, actorEmail: user?.email ?? null, studioId: outcome === "blocked" ? null : studioId, targetType: "studio", targetId: studioId,
    action: input?.exempt === true ? "platform_fee_exemption_recorded" : "platform_fee_exemption_ended", outcome, ...(result ? { metadata: { result } } : {}),
  });
  if (!user || !isAdmin(user)) {
    await log("blocked");
    return { ok: false, error: "Not authorized." };
  }
  if (!studioId || typeof input.exempt !== "boolean") return { ok: false, error: NOT_SAVED };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 1 || reason.length > 1000) return { ok: false, error: "Write down the reason, in 1,000 characters at most." };

  const { data, error } = await createAdminClient().rpc("set_studio_platform_fee_exemption", {
    p_studio_id: studioId, p_exempt: input.exempt, p_actor: user.email ?? user.id, p_reason: reason,
  });
  const result = error ? dbErrorCode(error) : String(data);
  await log(result === "ok" ? "succeeded" : "failed", result);
  revalidatePath(`/admin/studios/${studioId}`);
  if (result === "ok") return { ok: true };
  if (result === "unchanged") return { ok: false, error: "Someone else already changed this. Reload the page." };
  return { ok: false, error: NOT_SAVED };
}
