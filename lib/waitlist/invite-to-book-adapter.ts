import "server-only";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { addDays, localDateString } from "@/lib/booking/tz";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import {
  sendWaitlistInvitationEmail,
  type DeliveryStudio,
} from "@/lib/waitlist/delivery/send";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import { offerWaitlistReconsentLink } from "@/lib/waitlist/sms-reconsent";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { WAIT_INVITATION_TTL_HOURS } from "@/lib/waitlist/invitation-window";
import { computeConsultationFit } from "@/lib/waitlist/send-time-fit";
import { ensureOpenRound } from "@/lib/waitlist/auto-round";
import {
  type BookingScope,
  type DefiniteInviteToBookRefusal,
  type EntryOnlyInput,
  type EntryOutcome,
  type InvitationDeliveryState,
  type InvitationOutcome,
  type InviteToBookFailure,
  type InviteToBookInput,
  type ResendInvitationInput,
  type WaitlistInvitationAdapter,
  ADMIT_REFUSAL_PRESENTATION,
  ADMIT_SERVER_SUCCESS,
  INDETERMINATE_ADMISSION,
  INVITE_TO_BOOK_FAILURES,
} from "@/lib/waitlist/invite-to-book-contract";


const FAILURE_SET = new Set<string>(INVITE_TO_BOOK_FAILURES);

function asFailure(code: unknown): InviteToBookFailure {
  return typeof code === "string" && FAILURE_SET.has(code)
    ? (code as InviteToBookFailure)
    : "unavailable";
}

type Session = {
  studioId: string;
  actorUserId: string;
  timezone: string;
  studio: DeliveryStudio;
};

async function resolveSession(): Promise<
  { ok: true; session: Session } | { ok: false; code: InviteToBookFailure }
> {
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") return { ok: false, code: "not_owner" };
    const actorUserId = practitioner.user_id;
    if (!actorUserId) return { ok: false, code: "not_a_member" };
    return {
      ok: true,
      session: {
        studioId: studio.id,
        actorUserId,
        timezone: studio.timezone ?? "UTC",
        studio: {
          id: studio.id,
          name: studio.name ?? null,
          timezone: studio.timezone ?? null,
          postcare_contact_email:
            (studio as { postcare_contact_email?: string | null }).postcare_contact_email ?? null,
          owner_email: (studio as { owner_email?: string | null }).owner_email ?? null,
        },
      },
    };
  } catch {
    return { ok: false, code: "unavailable" };
  }
}

function windowToDates(
  scope: BookingScope,
  timezone: string,
  now: Date,
): { start: string; end: string } {
  const start = localDateString(now, timezone);
  return { start, end: addDays(start, scope.windowDays - 1) };
}

const NO_ESTIMATE_LIMIT = 2_147_483_647;

const NOT_IMPLEMENTED_ATOMICALLY: InviteToBookFailure = "unavailable";

function readString(row: unknown, key: string): string | null {
  const v = (row as Record<string, unknown> | null)?.[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

function refusedOrIndeterminate(code: InviteToBookFailure): InvitationOutcome {
  return code === "unavailable"
    ? INDETERMINATE_ADMISSION
    : { state: "refused", code: code as DefiniteInviteToBookRefusal };
}

function refusalFromServer(result: unknown): InvitationOutcome {
  if (typeof result !== "string") return INDETERMINATE_ADMISSION;
  const mapped = (
    ADMIT_REFUSAL_PRESENTATION as Record<string, DefiniteInviteToBookRefusal | undefined>
  )[result];
  if (mapped) return { state: "refused", code: mapped };
  const authority = ADMIT_AUTHORITY_REFUSALS[result];
  if (authority) return { state: "refused", code: authority };
  return INDETERMINATE_ADMISSION;
}

const ADMIT_AUTHORITY_REFUSALS: Record<string, DefiniteInviteToBookRefusal | undefined> = {
  not_owner: "not_owner",
  not_a_member: "not_a_member",
};

function recordFailed(shape: "rpc_error" | "threw"): void {
  console.error(
    JSON.stringify({
      event: "waitlist_invitation_delivery_record_failed",
      shape,
      at: new Date().toISOString(),
    }),
  );
}

export async function recordObservedDelivery(
  studioId: string,
  invitationId: string,
  attempt: DeliveryAttempt,
): Promise<void> {
  if (!attempt.providerAttempted) return;

  try {
    const admin = createAdminClient();
    const { error } = await admin.rpc("record_waitlist_invitation_delivery", {
      p_studio_id: studioId,
      p_invitation_id: invitationId,
      p_disposition: attempt.state,
    });
    if (error) {
      recordFailed("rpc_error");
    }
  } catch {
    recordFailed("threw");
  }
}

export type DeliveryAttempt = {
  state: InvitationDeliveryState;
  providerAttempted: boolean;
};

function invitationUrlFor(rawToken: string): string {
  return `${getRequiredAppOrigin()}/invitation/${rawToken}`;
}

export async function deliverInvitation(args: {
  studio: DeliveryStudio;
  invitationId: string;
  recipientEmail: string;
  rawToken: string;
  issuedAt: Date;
  expiresAt: Date;
}): Promise<DeliveryAttempt> {
  try {
    let textsReconsentUrl: string | null = null;
    try {
      textsReconsentUrl = await offerWaitlistReconsentLink(
        createAdminClient(),
        { studioId: args.studio.id, invitationId: args.invitationId },
        new Date(),
      );
    } catch {
      textsReconsentUrl = null;
    }
    const result = await sendWaitlistInvitationEmail({
      notice: { admin: createAdminClient(), purpose: "waitlist_invitation" },
      studio: args.studio,
      invitationId: args.invitationId,
      recipientEmail: args.recipientEmail,
      textsReconsentUrl,
      invitationUrl: invitationUrlFor(args.rawToken),
      issuedAt: args.issuedAt,
      expiresAt: args.expiresAt,
    });
    return {
      state: deliveryStateFromDisposition(result.disposition.delivered),
      providerAttempted: result.disposition.providerAttempted,
    };
  } catch {
    return { state: "unknown", providerAttempted: false };
  }
}

async function deliverInvitationSms(args: {
  studio: DeliveryStudio;
  invitationId: string;
  rawToken: string;
}): Promise<void> {
  try {
    await sendWaitlistInvitationSms({
      admin: createAdminClient(),
      studio: args.studio,
      invitationId: args.invitationId,
      invitationUrl: invitationUrlFor(args.rawToken),
    });
  } catch {
    console.error(
      JSON.stringify({
        event: "waitlist_invitation_sms_failed",
        shape: "threw",
        at: new Date().toISOString(),
      }),
    );
    await recordOpsAlert({
      severity: "warning",
      event: "sms_send_failed",
      message:
        "A waitlist invitation text failed with an unexpected error and may not have been sent; the invitation email is unaffected.",
      studioId: args.studio.id,
      route: "lib/waitlist/invite-to-book-adapter",
      safeDetails: { purpose: "waitlist_invitation", shape: "threw" },
    });
  }
}

function scheduleOffResponsePath(work: () => Promise<void>): void {
  const task = new Promise<void>((resolve) => setTimeout(resolve, 0))
    .then(work)
    .catch(() => {
    });
  try {
    after(task);
  } catch {
  }
}

function deliveryStateFromDisposition(delivered: unknown): InvitationDeliveryState {
  return delivered === "yes" ? "accepted" : delivered === "no" ? "refused" : "unknown";
}

export function validateInviteInput(input: InviteToBookInput): InviteToBookFailure | null {
  const serviceId: unknown = input.scope.serviceId;
  if (typeof serviceId !== "string" || serviceId.trim() === "") {
    return "scope_not_supported";
  }
  if (
    !Number.isInteger(input.scope.windowDays) ||
    input.scope.windowDays < 1 ||
    input.scope.windowDays > 365
  ) {
    return "invalid_input";
  }
  const weekdays = input.scope.allowedWeekdays;
  if (weekdays !== null && weekdays.length === 0) return "invalid_input";
  if (weekdays !== null && weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    return "invalid_input";
  }
  return null;
}

const SEND_COMMAND_ABSENT = new Set(["PGRST202", "42883"]);

class AdmissionCommandAdapter implements WaitlistInvitationAdapter {
  readonly capabilities = {
    enforcesScope: true,
    canResend: false,
    canCancel: true,
    canReturnToWaitlist: false,
    canRemove: false,
  } as const;

  async inviteToBook(input: InviteToBookInput): Promise<InvitationOutcome> {
    const resolved = await resolveSession();
    if (!resolved.ok) return refusedOrIndeterminate(resolved.code);
    const { studioId, actorUserId, timezone, studio } = resolved.session;

    const invalid = validateInviteInput(input);
    if (invalid) return refusedOrIndeterminate(invalid);
    const weekdays = input.scope.allowedWeekdays;

    const { start, end } = windowToDates(input.scope, timezone, new Date());
    const admin = createAdminClient();

    const beyondEstimate = input.beyondEstimate === true;
    let fitForCommand: number;
    if (beyondEstimate) {
      fitForCommand = NO_ESTIMATE_LIMIT;
    } else {
      const fit = await computeConsultationFit({
        admin,
        studioId,
        serviceId: input.scope.serviceId,
        windowDays: input.scope.windowDays,
        allowedWeekdays: weekdays,
      });
      if (!fit.ok) return refusedOrIndeterminate("unavailable");
      fitForCommand = fit.fit;
    }

    const admit = () =>
      admin.rpc("admit_new_client_waitlist_entry", {
        p_studio_id: studioId,
        p_actor_user_id: actorUserId,
        p_entry_id: input.entryId,
        p_service_id: input.scope.serviceId,
        p_start_date: start,
        p_end_date: end,
        p_allowed_weekdays: weekdays === null ? null : [...weekdays],
        p_ttl_hours: WAIT_INVITATION_TTL_HOURS,
        p_fit: fitForCommand,
      });
    let { data, error } = await admit();
    if (!error) {
      const first = (Array.isArray(data) ? data[0] : data) as { result?: unknown } | null;
      if (first?.result === "no_round_open") {
        if (await ensureOpenRound(admin, studioId, actorUserId)) ({ data, error } = await admit());
      }
    }

    if (error && SEND_COMMAND_ABSENT.has(String((error as { code?: unknown }).code))) {
      return { state: "refused", code: "not_yet_available" };
    }
    if (error) return INDETERMINATE_ADMISSION;

    const row = Array.isArray(data) ? data[0] : data;
    const result = (row as { result?: unknown } | null)?.result;
    if (result !== ADMIT_SERVER_SUCCESS) {
      return refusalFromServer(result);
    }

    const expiresAt = readString(row, "expires_at");
    const issuedAt = readString(row, "issued_at");
    const rawToken = readString(row, "raw_token");
    const recipientEmail = readString(row, "delivery_email");
    const invitationId = readString(row, "invitation_id");

    if (!expiresAt || !issuedAt || !rawToken || !recipientEmail || !invitationId) {
      return { state: "committed", expiresAt: expiresAt ?? "", delivery: "unknown" };
    }

    scheduleOffResponsePath(() => deliverInvitationSms({ studio, invitationId, rawToken }));
    const attempt = await deliverInvitation({
      studio,
      invitationId,
      recipientEmail,
      rawToken,
      issuedAt: new Date(issuedAt),
      expiresAt: new Date(expiresAt),
    });
    const delivery = attempt.state;

    await recordObservedDelivery(studio.id, invitationId, attempt);

    return { state: "committed", expiresAt, delivery };
  }

  async cancelInvitation(input: EntryOnlyInput): Promise<EntryOutcome> {
    const resolved = await resolveSession();
    if (!resolved.ok) return { ok: false, code: resolved.code };
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("release_new_client_waitlist_entry", {
      p_studio_id: resolved.session.studioId,
      p_entry_id: input.entryId,
      p_actor_user_id: resolved.session.actorUserId,
    });
    if (error) return { ok: false, code: "unavailable" };
    const row = Array.isArray(data) ? data[0] : data;
    const result = (row as { result?: unknown } | null)?.result ?? data;
    return result === "released" ? { ok: true } : { ok: false, code: asFailure(result) };
  }


  async resendInvitation(_input: ResendInvitationInput): Promise<InvitationOutcome> {
    void _input;
    return INDETERMINATE_ADMISSION;
  }

  async returnToWaitlist(_input: EntryOnlyInput): Promise<EntryOutcome> {
    void _input;
    return { ok: false, code: NOT_IMPLEMENTED_ATOMICALLY };
  }

  async removeFromWaitlist(_input: EntryOnlyInput): Promise<EntryOutcome> {
    void _input;
    return { ok: false, code: NOT_IMPLEMENTED_ATOMICALLY };
  }
}

export const admissionCommandAdapter: WaitlistInvitationAdapter =
  new AdmissionCommandAdapter();

export { windowToDates as __windowToDatesForTest };
export { refusalFromServer as __refusalFromServerForTest };
export { ADMIT_AUTHORITY_REFUSALS };
export { deliveryStateFromDisposition as __deliveryStateFromDispositionForTest };
