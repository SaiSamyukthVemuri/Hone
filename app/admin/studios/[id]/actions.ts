"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { deliverWelcomeEmail } from "@/lib/email/send-welcome";
import { logAdminAction } from "@/lib/audit/admin-actions";

import type { WelcomeEmailResult } from "@/lib/email/send-welcome";
import { auditOutcomeFor } from "./audit-outcome";

export type ResendWelcomeResult = {
  ok: boolean;
  status?: WelcomeEmailResult;
  error?: string;
};

export async function resendWelcomeEmailAction(
  studioId: string,
): Promise<ResendWelcomeResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    await logAdminAction({
      actorUserId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      action: "welcome_email_resent",
      targetType: "studio",
      targetId: studioId,
      outcome: "blocked",
    });
    return { ok: false, error: "Not authorized." };
  }

  const admin = createAdminClient();
  const { data: studio, error } = await admin
    .from("studios")
    .select("id, name, slug, owner_email")
    .eq("id", studioId)
    .maybeSingle();
  if (error || !studio) {
    return { ok: false, error: "Studio not found." };
  }

  const { data: owner, error: ownerErr } = await admin
    .from("practitioners")
    .select("id")
    .eq("studio_id", studio.id)
    .eq("role", "owner")
    .eq("active", true)
    .not("user_id", "is", null)
    .limit(1)
    .maybeSingle();
  if (ownerErr) {
    return { ok: false, error: "Could not check the studio owner." };
  }
  const status = await deliverWelcomeEmail(admin, {
    studioId: studio.id,
    ownerDisplayName: null,
    ownerEmail: studio.owner_email,
    studioName: studio.name,
    plan: null,
    invited: !owner,
    origin: getRequiredAppOrigin(),
  });

  await logAdminAction({
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    studioId: studio.id,
    targetType: "studio",
    targetId: studio.id,
    action: "welcome_email_resent",
    outcome: auditOutcomeFor(status),
    metadata: { slug: studio.slug ?? undefined, welcome_email_result: status },
  });

  revalidatePath(`/admin/studios/${studioId}`);
  return { ok: status !== "failed", status };
}

export async function markBookingPageReviewedAction(formData: FormData): Promise<void> {
  const studioId = formData.get("studio_id");
  if (typeof studioId !== "string" || !studioId) return;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    await logAdminAction({
      actorUserId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      action: "booking_page_reviewed",
      targetType: "studio",
      targetId: studioId,
      outcome: "blocked",
    });
    return;
  }
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("studio_booking_page_reviews")
    .update({ reviewed_at: new Date().toISOString(), reviewed_by: user.email ?? user.id })
    .eq("studio_id", studioId)
    .is("reviewed_at", null)
    .select("studio_id");
  const changed = (data?.length ?? 0) > 0;
  await logAdminAction({
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    studioId,
    targetType: "studio",
    targetId: studioId,
    action: "booking_page_reviewed",
    outcome: error ? "failed" : changed ? "succeeded" : "blocked",
    ...(error || changed ? {} : { metadata: { reason: "no_unreviewed_row" } }),
  });
  revalidatePath(`/admin/studios/${studioId}`);
}
