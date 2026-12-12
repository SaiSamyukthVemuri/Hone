"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { repairFailedCharge, type RepairFailedChargeOutcome, type RepairReceipt } from "@/lib/billing/repair-failed-charge";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE = "/admin/payments/manual-review";
const MISMATCH_EVENT = "payment_intent_succeeded_local_terminal_mismatch";

// Security: operator-only; the 0459 command is the only writer (HON-196).
export async function repairFailedChargeAction(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    if (user) {
      await logAdminAction({
        actorUserId: user.id,
        actorEmail: user.email ?? null,
        targetType: "payment_charge_attempt",
        action: "payment_charge_repaired",
        outcome: "blocked",
      });
    }
    throw new Error("Not authorized.");
  }

  const attemptId = String(formData.get("attempt_id") ?? "");
  const alertId = String(formData.get("alert_id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);
  if (!UUID_RE.test(attemptId) || !UUID_RE.test(alertId) || reason.length === 0) {
    redirect(`${PAGE}?chargeRepair=invalid_input`);
    return;
  }

  let outcome: RepairFailedChargeOutcome;
  let receipt: RepairReceipt | undefined;
  try {
    ({ outcome, receipt } = await repairFailedCharge({ attemptId, operatorId: user.id, reason }));
  } catch (err) {
    await logAdminAction({
      actorUserId: user.id,
      actorEmail: user.email ?? null,
      targetType: "payment_charge_attempt",
      targetId: attemptId,
      action: "payment_charge_repaired",
      outcome: "failed",
      metadata: { result: "error" },
    });
    throw new Error("Could not record the charge as paid.", { cause: err });
  }

  const done = outcome === "repaired" || outcome === "already_repaired";
  let alertResolved: boolean | null = null;
  if (done) {
    const admin = createAdminClient();
    const { data: closed, error: alertError } = await admin
      .from("ops_alerts")
      .update({
        resolved_at: new Date().toISOString(),
        resolution_note: `Recorded as paid by an operator (HON-196 repair, result ${outcome}).`,
      })
      .eq("id", alertId)
      .eq("event", MISMATCH_EVENT)
      .eq("safe_details->>attempt_id", attemptId)
      .is("resolved_at", null)
      .select("id");
    alertResolved = !alertError && Array.isArray(closed) && closed.length > 0;
  }
  await logAdminAction({
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    targetType: "payment_charge_attempt",
    targetId: attemptId,
    action: "payment_charge_repaired",
    outcome: done ? "succeeded" : "failed",
    metadata: { result: outcome, receipt: receipt ?? null, alert_resolved: alertResolved },
  });
  revalidatePath(PAGE);
  let code: string = outcome;
  if (outcome === "repaired") {
    code = receipt === "sent" ? "repaired" : receipt === "uncertain" ? "repaired_receipt_uncertain" : "repaired_no_receipt";
    if (alertResolved !== true) code += "_alert_open";
  }
  redirect(`${PAGE}?chargeRepair=${code}`);
}
