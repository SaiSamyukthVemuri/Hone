"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { claimOpsAlertOnce } from "@/lib/ops/alerts";
import { submissionId, SUBMISSION_REQUIRED } from "@/lib/actions/submission";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { dbErrorCode } from "@/lib/logging/error-class";

export async function sendTestCriticalAlertAction(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    throw new Error("Unauthorized.");
  }

  const dedupeKey = submissionId(formData, "test-critical-alert", "platform", user.id);
  if (!dedupeKey) throw new Error(SUBMISSION_REQUIRED.error);
  const claim = await claimOpsAlertOnce({
    dedupeKey,
    severity: "critical",
    event: "smoke_test_critical_alert_app_path",
    message: "PR #195 app-path smoke test critical alert",
    safeDetails: {
      smoke: true,
      pr: 195,
      path: "app",
    },
  });

  if (claim === "unrecorded") throw new Error("Could not confirm the test alert. Check Operations before trying again.");
  revalidatePath("/admin/ops-alerts");
}

export async function resolveOpsAlertAction(
  formData: FormData,
): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    await logAdminAction({
      actorUserId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      action: "ops_alert_resolved",
      targetType: "ops_alert",
      outcome: "blocked",
    });
    throw new Error("Unauthorized.");
  }

  const alertId = formData.get("alert_id");
  if (typeof alertId !== "string" || !alertId) {
    throw new Error("Missing alert id.");
  }
  const rawNote = formData.get("resolution_note");
  const note =
    typeof rawNote === "string" && rawNote.trim().length > 0
      ? rawNote.trim().slice(0, 2000)
      : null;

  const admin = createAdminClient();

  const { data: practitionerRows, error: practitionerLookupError } = await admin
    .from("practitioners")
    .select("id")
    .eq("user_id", user.id)
    .eq("active", true);

  if (practitionerLookupError) {
    console.error(
      JSON.stringify({
        event: "ops_alert_resolver_practitioner_lookup_failed",
        code: dbErrorCode(practitionerLookupError),
        timestamp: new Date().toISOString(),
      }),
    );
  }

  const practitionerId =
    !practitionerLookupError && practitionerRows && practitionerRows.length === 1
      ? (practitionerRows[0] as { id: string }).id
      : null;

  const { data: resolved, error } = await admin
    .from("ops_alerts")
    .update({
      resolved_at: new Date().toISOString(),
      resolved_by_practitioner_id: practitionerId,
      resolution_note: note,
    })
    .eq("id", alertId)
    .is("resolved_at", null)
    .select("id");
  if (error) {
    await logAdminAction({
      actorUserId: user.id,
      actorEmail: user.email ?? null,
      targetType: "ops_alert",
      targetId: alertId,
      action: "ops_alert_resolved",
      outcome: "failed",
      metadata: { has_resolution_note: note != null },
    });
    throw new Error(`Failed to resolve the alert: ${dbErrorCode(error)}`);
  }

  if (resolved?.length === 1) {
    await logAdminAction({
      actorUserId: user.id,
      actorEmail: user.email ?? null,
      targetType: "ops_alert",
      targetId: alertId,
      action: "ops_alert_resolved",
      outcome: "succeeded",
      metadata: { has_resolution_note: note != null },
    });
  }

  revalidatePath("/admin/ops-alerts");
}
