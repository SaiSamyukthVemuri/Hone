"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { decideSharedNumberRequest, readSharedNumberRequest, type SharedNumberDecision } from "@/lib/sms/shared-number-setup";
import { sharedNumberTakesStudios } from "@/lib/sms/shared-number-account";
import { readStudioSmsPauseState } from "@/lib/sms/studio-pause";
import { notifyTextingNeedsChanges, notifyTextingReady } from "@/lib/sms/texting-ready-notice";
import type { DecisionNotice } from "./notices";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /\p{Cc}/u;
const PAGE = "/admin/texting-requests";
const AUDIT = { action: "sms_shared_number_decided", targetType: "sms_shared_number_request" } as const;

function parseDecision(formData: FormData): SharedNumberDecision | null {
  const decision = formData.get("decision");
  if (decision === "approved") return { decision };
  const reason = formData.get("reason");
  if (decision !== "declined" || typeof reason !== "string") return null;
  const trimmed = reason.trim();
  return trimmed.length >= 3 && trimmed.length <= 200 && !CONTROL.test(trimmed) ? { decision, reason: trimmed } : null;
}

function finish(notice: DecisionNotice): never {
  revalidatePath(PAGE);
  redirect(`${PAGE}?result=${notice}`);
}

export async function decideTextingRequestAction(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    await logAdminAction({ ...AUDIT, actorUserId: user?.id ?? null, actorEmail: user?.email ?? null, outcome: "blocked" });
    throw new Error("Not authorized.");
  }

  const studioId = formData.get("studioId");
  const requestId = formData.get("requestId");
  const answer = parseDecision(formData);
  if (typeof studioId !== "string" || !UUID.test(studioId) || typeof requestId !== "string" || !UUID.test(requestId)) return finish("changed");
  if (!answer) return finish("invalid_input");

  const admin = createAdminClient();
  // Security: the form's studio counts only when the database says this request is that studio's.
  const current = await readSharedNumberRequest(admin, studioId);
  if (current.state.kind === "not_available") return finish("not_available");
  if (current.state.kind === "unreadable") return finish("not_read");
  if (current.requestId !== requestId) return finish("changed");
  // Constraint: approving a paused studio would lose its ready notice, so the approval waits.
  if (answer.decision === "approved" && (await readStudioSmsPauseState(admin, studioId)) !== "not_paused") return finish("paused");

  const result = await decideSharedNumberRequest(admin, { ...answer, requestId, decidedBy: `admin:${user.id}` });
  const recorded = result === answer.decision || result === "unchanged";
  await logAdminAction({
    ...AUDIT,
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    studioId,
    targetId: requestId,
    outcome: recorded ? "succeeded" : "failed",
    metadata: { decision: answer.decision, result },
  });
  if (!recorded) return finish(result === "approved" || result === "declined" ? "failed" : result);
  // Constraint: with no shared number to ask for again, a call to correct the request would mislead the owner.
  if (answer.decision === "declined" && !sharedNumberTakesStudios()) return finish("declined_closed");
  if (answer.decision === "declined") {
    await notifyTextingNeedsChanges({ studioId, decisionId: requestId });
    return finish("declined");
  }
  const told = await notifyTextingReady({ admin, studioId, approvalId: requestId });
  return finish(told === "told" ? "approved" : "approved_not_sending");
}
