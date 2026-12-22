"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { deliverRenewedOwnerWelcome, deliverWelcomeEmail } from "@/lib/email/send-welcome";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { ownerInviteEnded, ownerInviteStatus, type OwnerInviteRow } from "@/lib/studios/owner-invite-status";

import type { WelcomeEmailResult } from "@/lib/email/send-welcome";
import type { AdminActionOutcome } from "@/lib/audit/admin-actions";
import { auditOutcomeFor } from "./audit-outcome";

export type ResendWelcomeResult = {
  ok: boolean;
  status?: WelcomeEmailResult;
  error?: string;
};

export type RenewOwnerInvitationResult = ResendWelcomeResult & { needsConfirmation?: boolean };

type OwnerInvitation = OwnerInviteRow & { email: string; display_name: string | null; created_at: string };

// Constraint: the expiry column is absent before 0447, so every column is read rather than naming it.
function readOwnerInvitations(admin: ReturnType<typeof createAdminClient>, studioId: string) {
  return admin.from("pending_invitations").select("*").eq("studio_id", studioId).eq("role", "owner");
}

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
  if (!owner) {
    const { data: invites, error: invitesErr } = await readOwnerInvitations(admin, studio.id);
    if (invitesErr) return { ok: false, error: "Could not check the owner invitation." };
    if (ownerInviteEnded(ownerInviteStatus((invites ?? []) as OwnerInvitation[], new Date()))) {
      return { ok: false, error: "The owner's invitation no longer works. Send a new invitation instead." };
    }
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
    metadata: { slug: studio.slug ?? undefined, delivery_result: status },
  });

  revalidatePath(`/admin/studios/${studioId}`);
  return { ok: status !== "failed", status };
}

export async function sendNewOwnerInvitationAction(
  studioId: string,
  confirmSecondStudio = false,
): Promise<RenewOwnerInvitationResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const authorized = Boolean(user && isAdmin(user));
  const audit = (outcome: AdminActionOutcome, metadata?: Record<string, unknown>) =>
    logAdminAction({
      actorUserId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      studioId: authorized ? studioId : null,
      targetType: "studio",
      targetId: studioId,
      action: "owner_invitation_renewed",
      outcome,
      metadata,
    });
  if (!authorized) {
    await audit("blocked");
    return { ok: false, error: "Not authorized." };
  }

  const admin = createAdminClient();
  const [studioRes, ownerRes, invitesRes] = await Promise.all([
    admin.from("studios").select("id, name, owner_email").eq("id", studioId).maybeSingle(),
    admin
      .from("practitioners")
      .select("id")
      .eq("studio_id", studioId)
      .eq("role", "owner")
      .eq("active", true)
      .not("user_id", "is", null)
      .limit(1)
      .maybeSingle(),
    readOwnerInvitations(admin, studioId),
  ]);
  const studio = studioRes.data;
  if (studioRes.error || !studio) return { ok: false, error: "Studio not found." };
  if (ownerRes.error || invitesRes.error) return { ok: false, error: "Could not check the owner invitation." };
  const invites = (invitesRes.data ?? []) as OwnerInvitation[];
  if (ownerRes.data || !ownerInviteEnded(ownerInviteStatus(invites, new Date()))) {
    await audit("blocked", { reason: "not_renewable" });
    return { ok: false, error: "This studio does not need a new owner invitation. Refresh the page to see its current state." };
  }

  const ownerEmail = studio.owner_email.trim().toLowerCase();
  const [latest] = invites
    .filter((row) => row.email.toLowerCase() === ownerEmail)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const ownerDisplayName = latest?.display_name ?? null;
  const { error: expireErr } = await admin.rpc("expire_pending_invitations", {
    p_studio_id: studio.id,
    p_email: ownerEmail,
  });
  const invite = expireErr
    ? null
    : await admin.rpc("hone_admin_invite_studio_owner", {
        p_studio: studio.id,
        p_email: ownerEmail,
        p_display_name: ownerDisplayName,
        p_second_studio: confirmSecondStudio === true,
      });
  const invited = invite && !invite.error ? invite.data : null;
  if (invited === "needs_confirmation") {
    await audit("blocked", { reason: "owner_needs_confirmation" });
    return {
      ok: false,
      needsConfirmation: true,
      error: "This owner already has a studio or a paid signup. Tick the box to invite them to this studio too, then send again. A Checkout still open will then pay for this studio.",
    };
  }
  if (invited !== "invited") {
    await audit("failed", { reason: "owner_invite_failed" });
    return { ok: false, error: "The new invitation was not created and nothing was sent. Refresh the page and try again." };
  }

  const status = await deliverRenewedOwnerWelcome(admin, {
    studioId: studio.id,
    ownerDisplayName,
    ownerEmail,
    studioName: studio.name,
    plan: null,
    invited: true,
    origin: getRequiredAppOrigin(),
  });
  await audit("succeeded", { delivery_result: status });
  revalidatePath(`/admin/studios/${studioId}`);
  return { ok: true, status };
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
