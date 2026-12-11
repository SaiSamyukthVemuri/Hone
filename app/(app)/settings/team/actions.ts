"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type { InvitationRole, PendingInvitation } from "@/lib/types/database";
import { planInvitation, readOpenInvitation, sameAddress, writeInvitation } from "@/lib/team/invitation-plan";
import { getResendTransport, FROM_ADDRESS } from "@/lib/email/client";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";
import { STUDIO_DAILY_INVITATION_LIMIT, limitStudioInvitations } from "@/lib/rate-limit/public";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES: ReadonlyArray<InvitationRole> = ["owner", "practitioner", "receptionist"];

export type InviteResult =
  | { ok: true; email: string }
  | { ok: false; error: string };

function nullableString(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

type OwnerContext = {
  studioId: string;
  practitionerId: string;
  inviterName: string;
  studioName: string;
};

const OWNER_ONLY_MESSAGE = "Only studio owners can manage the team.";

async function assertOwner(): Promise<OwnerContext> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new Error(OWNER_ONLY_MESSAGE);
  }
  return {
    studioId: studio.id,
    practitionerId: practitioner.id,
    inviterName:
      practitioner.display_name?.trim() ||
      practitioner.email ||
      "A teammate",
    studioName: studio.name,
  };
}

async function sendInvitationEmail(params: {
  inviteeEmail: string;
  inviteeDisplayName: string | null;
  studioName: string;
  inviterName: string;
}): Promise<void> {
  const transport = getResendTransport();
  if (!transport) {
    console.warn(
      "Skipping invitation email: Resend client is not configured.",
    );
    return;
  }

  const { subject, html, text } = buildInvitationEmail(params);
  try {
    const { error } = await transport.emails.send({
      from: FROM_ADDRESS,
      to: params.inviteeEmail,
      subject,
      html,
      text,
    });
    if (error) {
      safeLog.error(invitationEmailFailure("provider_error", error));
    }
  } catch (error) {
    safeLog.error(invitationEmailFailure("transport_threw", error));
  }
}

const ERROR_NAME_RE = /^[A-Za-z_]{1,64}$/;

function invitationEmailFailure(
  kind: "provider_error" | "transport_threw",
  error: unknown,
): string {
  const rawName =
    error && typeof error === "object" && "name" in error ? error.name : undefined;
  const name =
    typeof rawName === "string" && ERROR_NAME_RE.test(rawName) ? rawName : "unknown";
  const status =
    error && typeof error === "object" && "statusCode" in error
      ? error.statusCode
      : undefined;
  const retryable =
    kind === "transport_threw" ||
    typeof status !== "number" ||
    status === 429 ||
    status >= 500;
  return `team_invitation_email_failed:${kind}:${name}:retryable=${retryable}`;
}

export async function invitePractitionerAction(
  formData: FormData,
): Promise<InviteResult> {
  const rawEmail = nullableString(formData.get("email"));
  if (!rawEmail || !EMAIL_RE.test(rawEmail)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  const email = rawEmail.toLowerCase();

  const roleRaw = formData.get("role");
  const role =
    typeof roleRaw === "string" && VALID_ROLES.includes(roleRaw as InvitationRole)
      ? (roleRaw as InvitationRole)
      : "practitioner";
  const displayName = nullableString(formData.get("display_name"));

  let context: OwnerContext;
  try {
    context = await assertOwner();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.message === OWNER_ONLY_MESSAGE ? OWNER_ONLY_MESSAGE : "Unauthorized.",
    };
  }
  return issueInvitation(context, { email, role, displayName });
}

async function issueInvitation(
  { studioId, practitionerId, inviterName, studioName }: OwnerContext,
  { email, role, displayName }: { email: string; role: InvitationRole; displayName: string | null },
): Promise<InviteResult> {
  const supabase = await createClient();

  const { data: activePractitioners, error: existingErr } = await supabase
    .from("practitioners")
    .select("id, email")
    .eq("studio_id", studioId)
    .eq("active", true);
  if (existingErr) {
    return { ok: false, error: "Could not check existing practitioners." };
  }
  const existingPractitioner = ((activePractitioners ?? []) as Array<{ email: string | null }>).some((p) =>
    sameAddress(p.email, email),
  );
  if (existingPractitioner) {
    return {
      ok: false,
      error: `${email} is already a practitioner at this studio.`,
    };
  }

  if (role === "receptionist") {
    const { data: activeDesk, error: deskErr } = await supabase
      .from("studio_receptionists")
      .select("id, email")
      .eq("studio_id", studioId)
      .eq("active", true);
    if (deskErr) {
      return { ok: false, error: "Could not check the front desk team." };
    }
    if (((activeDesk ?? []) as Array<{ email: string | null }>).some((d) => sameAddress(d.email, email))) {
      return { ok: false, error: `${email} is already on this studio's front desk.` };
    }
  }

  const openRead = await readOpenInvitation(supabase, studioId, email);
  if (!openRead.ok) {
    return { ok: false, error: "Could not check existing invitations." };
  }
  const openInvite = openRead.open;
  const now = new Date();
  const plan = planInvitation(openInvite, role, now);
  if (plan.kind === "refuse_pending") {
    return {
      ok: false,
      error:
        plan.role === role || openInvite?.expires_at == null
          ? `${email} already has a pending invite at this studio.`
          : `${email} already has a pending invite at this studio as ${plan.role === "owner" ? "an" : "a"} ${plan.role}. Revoke it first to invite them with a different role.`,
    };
  }

  // Security: at most 50 invitation emails per studio per day (AUD1878-05), checked after every other refusal.
  const cap = await limitStudioInvitations(studioId);
  if (!cap.allowed) {
    return {
      ok: false,
      error: `Your studio has sent ${STUDIO_DAILY_INVITATION_LIMIT} invitations today. You can send more tomorrow.`,
    };
  }

  const inviteeName = plan.kind === "refresh" ? (displayName ?? plan.displayName) : displayName;
  const write = await writeInvitation(
    supabase,
    plan,
    { studioId, email, invitedBy: practitionerId, role, displayName: inviteeName },
    now,
  );

  if (!write.ok) {
    if (write.reason === "changed") {
      return { ok: false, error: "That invitation changed while you were sending it. Reload the page and try again." };
    }
    if (write.reason === "duplicate_here") {
      return { ok: false, error: `Someone at this studio just invited ${email}. Reload the page to see that invitation.` };
    }
    if (write.reason === "duplicate_elsewhere") {
      return {
        ok: false,
        error: `${email} can't be invited right now because an earlier invitation to this address is still open. Contact Hone support to clear it, then invite them again.`,
      };
    }
    return { ok: false, error: write.message };
  }

  await sendInvitationEmail({
    inviteeEmail: email,
    inviteeDisplayName: inviteeName,
    studioName,
    inviterName,
  });

  revalidatePath("/settings/team");
  return { ok: true, email };
}

export async function resendInvitationAction(formData: FormData): Promise<InviteResult> {
  const id = formData.get("id");
  if (typeof id !== "string" || !id) {
    return { ok: false, error: "Missing invitation id." };
  }
  let context: OwnerContext;
  try {
    context = await assertOwner();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.message === OWNER_ONLY_MESSAGE ? OWNER_ONLY_MESSAGE : "Unauthorized.",
    };
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("pending_invitations")
    .select("*")
    .eq("id", id)
    .eq("studio_id", context.studioId)
    .in("status", ["pending", "expired"])
    .maybeSingle();
  if (error) {
    return { ok: false, error: "Could not load that invitation." };
  }
  const invitation = data as PendingInvitation | null;
  if (!invitation) {
    return { ok: false, error: "That invitation is no longer open. Reload the page." };
  }
  return issueInvitation(context, {
    email: invitation.email.toLowerCase(),
    role: invitation.role,
    displayName: invitation.display_name,
  });
}

export async function revokeInvitationAction(formData: FormData): Promise<void> {
  const id = formData.get("id");
  if (typeof id !== "string" || !id) {
    throw new Error("Missing invitation id.");
  }

  const { studioId } = await assertOwner();
  const supabase = await createClient();
  const { error } = await supabase
    .from("pending_invitations")
    .update({ status: "revoked" })
    .eq("id", id)
    .eq("studio_id", studioId)
    .eq("status", "pending");
  if (error) {
    throw new Error(`Failed to revoke invitation: ${dbErrorCode(error)}`);
  }
  revalidatePath("/settings/team");
}

export async function removePractitionerAction(formData: FormData): Promise<void> {
  const id = formData.get("id");
  if (typeof id !== "string" || !id) {
    throw new Error("Missing practitioner id.");
  }

  const { studioId, practitionerId } = await assertOwner();
  if (id === practitionerId) {
    throw new Error("You cannot remove yourself.");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_practitioner_active_locked", {
    p_studio_id: studioId,
    p_actor_practitioner_id: practitionerId,
    p_target_practitioner_id: id,
    p_active: false,
  });
  if (error || data !== "ok") {
    console.error(
      `team_action_db_error:remove_practitioner:${error ? dbErrorCode(error) : failureCode(null, data)}`,
    );
    if (data === "cannot_modify_owner")
      throw new Error("The studio owner cannot be removed.");
    if (data === "invalid_practitioner")
      throw new Error("Practitioner not found in this studio.");
    throw new Error("Could not remove the practitioner. Please try again.");
  }
  revalidatePath("/settings/team");
}
