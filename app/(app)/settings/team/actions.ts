"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { getOwnerTeamSeats } from "@/lib/subscriptions/owner-team-seats";
import { seatLimitMessage } from "@/lib/subscriptions/team-seats";
import type { InvitationRole } from "@/lib/types/database";
import { getResendTransport, FROM_ADDRESS } from "@/lib/email/client";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { seatRefusalMessage } from "@/lib/team-seats/errors";
import { actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { countUpcomingAppointments, upcomingAppointmentsLabel } from "@/lib/appointments/upcoming-count";
import { hasLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";
import { STUDIO_DAILY_INVITATION_LIMIT, limitStudioInvitations } from "@/lib/rate-limit/public";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES: ReadonlyArray<InvitationRole> = ["owner", "practitioner", "receptionist"];
const PG_UNIQUE_VIOLATION = "23505";
const PG_RAISE_EXCEPTION = "P0001";

export type InviteResult =
  | { ok: true; email: string; emailed: boolean }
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
}): Promise<boolean> {
  const transport = getResendTransport();
  if (!transport) {
    console.warn(
      "Skipping invitation email: Resend client is not configured.",
    );
    return false;
  }

  try {
    const { subject, html, text } = buildInvitationEmail({ ...params, signInUrl: `${getRequiredAppOrigin()}/login` });
    const { error } = await transport.emails.send({
      from: FROM_ADDRESS,
      to: params.inviteeEmail,
      subject,
      html,
      text,
    });
    if (error) {
      safeLog.error(invitationEmailFailure("provider_error", error));
      return false;
    }
    return true;
  } catch (error) {
    safeLog.error(invitationEmailFailure("transport_threw", error));
    return false;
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
  const emailPattern = email.replace(/[\\%_]/g, "\\$&");

  const roleRaw = formData.get("role");
  const role = roleRaw ?? "practitioner";
  if (typeof role !== "string" || !VALID_ROLES.includes(role as InvitationRole)) {
    return { ok: false, error: "Choose a valid team role." };
  }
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
  const { studioId, practitionerId, inviterName, studioName } = context;

  const supabase = await createClient();

  const { data: existingPractitioner, error: existingErr } = await supabase
    .from("practitioners")
    .select("id")
    .eq("studio_id", studioId)
    .ilike("email", emailPattern)
    .eq("active", true)
    .maybeSingle();
  if (existingErr) {
    return { ok: false, error: "Could not check existing practitioners." };
  }
  if (existingPractitioner) {
    return {
      ok: false,
      error: `${email} is already a practitioner at this studio.`,
    };
  }

  if (role === "receptionist") {
    let seats;
    try {
      seats = await getOwnerTeamSeats(studioId);
    } catch {
      return { ok: false, error: "Could not check the studio’s team seats. Try again." };
    }
    if (seats && seats.receptionist_limit === 0) {
      return { ok: false, error: "Receptionist invitations are unavailable for this studio." };
    }
    const { data: existingDesk, error: deskErr } = await supabase.from("studio_receptionists")
      .select("id").eq("studio_id", studioId).eq("email", email).eq("active", true).maybeSingle();
    if (deskErr) return { ok: false, error: "Could not check the front desk team." };
    if (existingDesk) return { ok: false, error: "This receptionist is already active at your studio." };
  }

  const { data: existingInvite, error: inviteErr } = await supabase
    .from("pending_invitations")
    .select("*")
    .eq("studio_id", studioId)
    .ilike("email", emailPattern)
    .eq("status", "pending")
    .maybeSingle();
  if (inviteErr) {
    return { ok: false, error: "Could not check existing invitations." };
  }
  if (existingInvite && hasLivePendingInvitation([existingInvite], new Date())) {
    return {
      ok: false,
      error: `${email} already has a pending invite at this studio.`,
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

  if (existingInvite) {
    const { error: endErr } = await supabase
      .from("pending_invitations")
      .update({ status: "revoked" })
      .eq("id", existingInvite.id)
      .eq("studio_id", studioId)
      .eq("status", "pending")
      .lte("expires_at", new Date().toISOString());
    if (endErr) {
      return { ok: false, error: userFacingDbFailure("send the invite", endErr, "team_invite_end_expired_failed") };
    }
  }

  const { error } = await supabase.from("pending_invitations").insert({
    studio_id: studioId,
    email,
    invited_by: practitionerId,
    role,
    display_name: displayName,
    status: "pending",
  });

  if (error) {
    const seatError = seatLimitMessage(error.code);
    if (seatError) return { ok: false, error: seatError };
    const seatRefusal = error.code === PG_RAISE_EXCEPTION ? seatRefusalMessage(error) : null;
    if (seatRefusal) return { ok: false, error: seatRefusal };
    if (error.code === PG_UNIQUE_VIOLATION) {
      return {
        ok: false,
        error: `${email} can't be invited right now because an earlier invitation to this address is still open. Contact Hone support to clear it, then invite them again.`,
      };
    }
    return { ok: false, error: userFacingDbFailure("send the invite", error, "team_invite_insert_failed") };
  }

  const emailed = await sendInvitationEmail({
    inviteeEmail: email,
    inviteeDisplayName: displayName,
    studioName,
    inviterName,
  });

  revalidatePath("/settings/team");
  return { ok: true, email, emailed };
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

export async function removePractitionerAction(formData: FormData): Promise<void | ActionResult> {
  const id = formData.get("id");
  if (typeof id !== "string" || !id) {
    throw new Error("Missing practitioner id.");
  }

  const { studioId, practitionerId } = await assertOwner();
  if (id === practitionerId) {
    throw new Error("You cannot remove yourself.");
  }

  const admin = createAdminClient();
  // Constraint: this read and the removal are not atomic, so a booking made between them is not caught.
  const upcoming = await countUpcomingAppointments(admin, studioId, id);
  if (upcoming === null) {
    return actionFailed("We couldn't check for upcoming appointments, so nobody was removed. Please try again.");
  }
  // Constraint: remove only with the number the owner confirmed; a missing number counts as zero.
  const confirmed = Number(formData.get("confirmed_upcoming") ?? 0);
  if (!(upcoming <= confirmed)) {
    return actionFailed(
      `This person now has ${upcomingAppointmentsLabel(upcoming)}, so they were not removed. Reload this page, review them, then remove again.`,
    );
  }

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
