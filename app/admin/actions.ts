"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { dbErrorCode } from "@/lib/logging/error-class";
import { schedulePlatformLeadAlert } from "@/lib/platform-leads/alert-delivery";

export async function markDemoContactedAction(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    await logAdminAction({
      actorUserId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      action: "demo_request_contacted",
      targetType: "demo_request",
      outcome: "blocked",
    });
    throw new Error("Not authorized.");
  }

  const id = formData.get("id");
  if (typeof id !== "string" || !id) {
    throw new Error("Missing demo request id.");
  }

  const admin = createAdminClient();
  const { data: contacted, error } = await admin
    .from("demo_requests")
    .update({ status: "contacted" })
    .eq("id", id)
    .or("status.is.null,status.neq.contacted")
    .select("id");
  if (error) {
    await logAdminAction({
      actorUserId: user.id,
      actorEmail: user.email ?? null,
      targetType: "demo_request",
      targetId: id,
      action: "demo_request_contacted",
      outcome: "failed",
    });
    throw new Error(`Failed to update demo request: ${dbErrorCode(error)}`);
  }
  if (contacted?.length === 1) {
    await logAdminAction({
      actorUserId: user.id,
      actorEmail: user.email ?? null,
      targetType: "demo_request",
      targetId: id,
      action: "demo_request_contacted",
      outcome: "succeeded",
    });
  }
  revalidatePath("/admin/leads");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function retryLeadAlertAction(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    await logAdminAction({
      actorUserId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      action: "platform_lead_alert_retried",
      targetType: "platform_lead_alert",
      outcome: "blocked",
    });
    throw new Error("Not authorized.");
  }

  const ids = formData.getAll("id");
  const id = ids[0];
  if (ids.length !== 1 || typeof id !== "string" || !UUID_RE.test(id)) {
    throw new Error("Missing lead alert id.");
  }
  const generations = formData.getAll("send_generation");
  const decisions = formData.getAll("decision");
  const generation = generations[0];
  const decision = decisions[0];
  if (generations.length !== 1 || typeof generation !== "string" || !/^[1-9]\d{0,9}$/.test(generation)
      || Number(generation) > 2147483647 || decisions.length !== 1
      || (decision !== "retry" && decision !== "received" && decision !== "verified_unsent")) {
    return redirect("/admin/leads?leadAlertRetry=invalid_input#lead-alerts");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("review_platform_lead_alert", {
    p_alert_id: id,
    p_generation: Number(generation),
    p_decision: decision,
    p_actor_user_id: user.id,
  });
  const result = error ? "db_error" : String(data);
  const requeued = result === "requeued";
  if (!requeued && result !== "received") {
    await logAdminAction({
      actorUserId: user.id,
      actorEmail: user.email ?? null,
      targetType: "platform_lead_alert",
      targetId: id,
      action: decision === "received" ? "platform_lead_alert_received" : "platform_lead_alert_retried",
      outcome: "failed",
      metadata: { result: retryNoticeCode(result), decision, generation: Number(generation) },
    });
  }
  if (error) {
    throw new Error("Failed to retry the lead alert.");
  }
  if (requeued) {
    schedulePlatformLeadAlert(id);
  }
  revalidatePath("/admin/leads");
  redirect(`/admin/leads?leadAlertRetry=${retryNoticeCode(result)}#lead-alerts`);
}

const RETRY_NOTICE_CODES = ["requeued", "received", "stale_generation", "not_failed", "possible_duplicate", "not_found", "invalid_input"] as const;

function retryNoticeCode(result: string): string {
  return (RETRY_NOTICE_CODES as readonly string[]).includes(result) ? result : "refused";
}
