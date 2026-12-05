"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { logAdminAction, type AdminActionOutcome } from "@/lib/audit/admin-actions";
import {
  SUSPENSION_REASON_MAX,
  SUSPENSION_REASON_MIN,
  setStudioSuspension,
  type SuspensionAction,
  type SuspensionOutcome,
} from "@/lib/admin/studio-suspension";

// HON-83. Suspend and Restore a studio from the admin studio detail page.
//
// isAdmin is re-checked here on the authenticated session (the /admin layout is not a gate for a
// direct action POST). The actor is taken ONLY from that session; the form supplies the studio,
// the reason and a request id generated when the confirmation opened, so a retried or
// double-submitted click is answered with the first outcome instead of writing twice.
//
// What suspension does is enforced elsewhere (0412 and the application gates); this action only
// changes the state and reports the server-confirmed result.

export type StudioSuspensionActionResult =
  | { ok: true; outcome: Exclude<SuspensionOutcome, "not_found">; suspended: boolean; suspendedAt: string | null }
  | { ok: false; message: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function auditAction(action: SuspensionAction): string {
  return action === "suspend" ? "studio_suspended" : "studio_restored";
}

async function changeSuspension(action: SuspensionAction, formData: FormData): Promise<StudioSuspensionActionResult> {
  const studioIdRaw = formData.get("studioId");
  const studioId = typeof studioIdRaw === "string" ? studioIdRaw : "";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Not authorized." };
  if (!user.email || !isAdmin(user.email)) {
    await logAdminAction({
      actorUserId: user.id,
      action: auditAction(action),
      targetType: "studio",
      targetId: UUID_RE.test(studioId) ? studioId : null,
      outcome: "blocked",
    });
    return { ok: false, message: "Not authorized." };
  }

  const reasonRaw = formData.get("reason");
  const reason = typeof reasonRaw === "string" ? reasonRaw.trim() : "";
  const requestIdRaw = formData.get("requestId");
  const requestId = typeof requestIdRaw === "string" ? requestIdRaw : "";
  if (!UUID_RE.test(studioId)) return { ok: false, message: "Studio not found." };
  if (!UUID_RE.test(requestId)) return { ok: false, message: "Please reload the page and try again." };
  if (reason.length < SUSPENSION_REASON_MIN || reason.length > SUSPENSION_REASON_MAX) {
    return {
      ok: false,
      message: `Enter a reason of ${SUSPENSION_REASON_MIN} to ${SUSPENSION_REASON_MAX} characters.`,
    };
  }

  const admin = createAdminClient();
  const result = await setStudioSuspension(admin, {
    studioId,
    action,
    reason,
    requestId,
    actor: { userId: user.id, email: user.email },
  });

  let outcome: AdminActionOutcome;
  let response: StudioSuspensionActionResult;
  if (result.kind === "error") {
    outcome = "failed";
    response = { ok: false, message: "The change was not confirmed. Nothing is known to have changed; reload the page to see the current state." };
  } else if (result.outcome === "not_found") {
    outcome = "failed";
    response = { ok: false, message: "Studio not found." };
  } else {
    outcome = result.outcome === "suspended" || result.outcome === "restored" ? "succeeded" : "blocked";
    response = {
      ok: true,
      outcome: result.outcome,
      suspended: result.suspendedAt !== null,
      suspendedAt: result.suspendedAt,
    };
  }

  // The reason itself is held by studio_lifecycle_events (0412), not here: this log's metadata
  // is truncated and redacted. This row links the action to the operator audit view.
  await logAdminAction({
    actorUserId: user.id,
    actorEmail: user.email,
    studioId,
    targetType: "studio",
    targetId: studioId,
    action: auditAction(action),
    outcome,
    requestId,
    metadata: { result: result.kind === "ok" ? result.outcome : result.code },
  });

  revalidatePath(`/admin/studios/${studioId}`);
  return response;
}

export async function suspendStudioAction(formData: FormData): Promise<StudioSuspensionActionResult> {
  return changeSuspension("suspend", formData);
}

export async function restoreStudioAction(formData: FormData): Promise<StudioSuspensionActionResult> {
  return changeSuspension("restore", formData);
}
