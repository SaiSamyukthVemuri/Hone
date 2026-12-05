"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { getOwnerTeamSeats } from "@/lib/subscriptions/owner-team-seats";
import { isDeskEnabled } from "@/lib/desk/flag";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { seatLimitMessage } from "@/lib/subscriptions/team-seats";
import type { InvitationRole } from "@/lib/types/database";
import { getResendTransport, FROM_ADDRESS } from "@/lib/email/client";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode, failureCode } from "@/lib/logging/error-class";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { readFrontDeskSummary } from "@/lib/team-seats/summary";
import { FRONT_DESK_FULL_MESSAGE, FRONT_DESK_OFF_MESSAGE, seatRefusalMessage } from "@/lib/team-seats/errors";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES: ReadonlyArray<InvitationRole> = ["owner", "practitioner", "receptionist"];
const PG_UNIQUE_VIOLATION = "23505";
const PG_RAISE_EXCEPTION = "P0001";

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

// Sends the invitation email through the SHARED transport (getResendTransport:
// the real Resend client, or the capture-ledger fake under the E2E marker, so a
// run can see and retry it like every other app email). Never throws; logs failures
// and lets the caller continue, since the pending_invitations row plus the
// share-message UI are the source of truth.
async function sendInvitationEmail(params: {
  inviteeEmail: string;
  inviteeDisplayName: string | null;
  studioName: string;
  inviterName: string;
}): Promise<void> {
  let origin: string;
  try {
    origin = getRequiredAppOrigin();
  } catch {
    console.warn("Skipping invitation email: the app origin is not configured.");
    return;
  }
  const transport = getResendTransport();
  if (!transport) {
    console.warn(
      "Skipping invitation email: Resend client is not configured.",
    );
    return;
  }

  const { subject, html, text } = buildInvitationEmail({ ...params, origin });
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

// MSG-LOG-RAW-ERROR: the provider's error object and a thrown error can carry
// the destination address and provider text, so the log line is a closed
// category, an error name only when it is a bare identifier, and a retryable
// flag (429 and 5xx retry, other 4xx do not, a throw is a transport failure).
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

  // Already an active practitioner in this studio?
  const { data: existingPractitioner, error: existingErr } = await supabase
    .from("practitioners")
    .select("id")
    .eq("studio_id", studioId)
    .ilike("email", email)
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
    // The env flag is the second "on" switch: with it off a receptionist could be invited and accepted but could not enter the desk. Refused for every
    // studio, with or without a plan row.
    if (!isDeskEnabled()) {
      return { ok: false, error: "Receptionist invitations are unavailable for this studio." };
    }
    let seats;
    try {
      seats = await getOwnerTeamSeats(studioId);
    } catch {
      return { ok: false, error: "Could not check the studio’s team seats. Try again." };
    }
    if (seats && (seats.receptionist_limit === 0)) {
      return { ok: false, error: "Receptionist invitations are unavailable for this studio." };
    }
    const { data: existingDesk, error: deskErr } = await supabase.from("studio_receptionists")
      .select("id").eq("studio_id", studioId).eq("email", email).eq("active", true).maybeSingle();
    if (deskErr) return { ok: false, error: "Could not check the front desk team." };
    if (existingDesk) return { ok: false, error: "This receptionist is already active at your studio." };
  }

  // The front desk is a platform-enabled, seat-limited feature (0390). This read only gives a good message early: the database refuses the
  // invitation itself (trigger) when the switch is off or no seat is free, including when two invitations race for the last seat.
  if (role === "receptionist") {
    const summary = await readFrontDeskSummary(studioId, practitionerId);
    if (!summary) return { ok: false, error: "Could not check the front desk seats. Please try again." };
    if (!summary.switchOn) return { ok: false, error: FRONT_DESK_OFF_MESSAGE };
    if (summary.seatsAvailable < 1) return { ok: false, error: FRONT_DESK_FULL_MESSAGE };
  }

  // Already invited at this studio (still pending)?
  const { data: existingInvite, error: inviteErr } = await supabase
    .from("pending_invitations")
    .select("id")
    .eq("studio_id", studioId)
    .ilike("email", email)
    .eq("status", "pending")
    .maybeSingle();
  if (inviteErr) {
    return { ok: false, error: "Could not check existing invitations." };
  }
  if (existingInvite) {
    return {
      ok: false,
      error: `${email} already has a pending invite at this studio.`,
    };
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
    // The front-desk guards (0390) raise P0001 for an off switch or a full seat count; the plan seat guard (0388) uses its own codes.
    // Say which, in plain words; any other refusal keeps the generic message below.
    const seatRefusal = (error.code === PG_RAISE_EXCEPTION ? seatRefusalMessage(error) : null) ?? seatLimitMessage(error.code);
    if (seatRefusal) return { ok: false, error: seatRefusal };
    if (error.code === PG_UNIQUE_VIOLATION) {
      return {
        ok: false,
        error: `${email} already has a pending invite at another studio. Ask them to accept or revoke that one first.`,
      };
    }
    return { ok: false, error: userFacingDbFailure("send the invite", error, "team_invite_insert_failed") };
  }

  // Fire-and-forget the email. Any failure stays inside sendInvitationEmail
  // and is logged; the invite row + share-message UI cover the user path.
  await sendInvitationEmail({
    inviteeEmail: email,
    inviteeDisplayName: displayName,
    studioName,
    inviterName,
  });

  revalidatePath("/settings/team");
  return { ok: true, email };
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

  // Part 4 Item 2: deactivation goes through the locked command (studios row →
  // capacity advisory lock), which validates the target (same-studio, not the
  // owner) and sets active=false atomically, no raw active=false browser write,
  // no leaked DB text. This is per-practitioner deactivation, NOT studio
  // structural retirement; the target's appointments are preserved.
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
