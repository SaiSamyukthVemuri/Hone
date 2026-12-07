import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { localDateString, localDayOfWeek } from "@/lib/booking/tz";
import { WAIT_INVITATION_TTL_HOURS } from "@/lib/waitlist/invitation-window";
import {
  evaluateInvitationScope,
  type InvitationScope,
  type ScopeRefusal,
} from "@/lib/booking/waitlist-invitation-scope";

export function contactHash(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v.length === 0) return null;
  return createHash("sha256").update(v, "utf8").digest("hex");
}

function hashEquals(a: string | null, b: string | null): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type Unavailable = { kind: "unavailable" };

export type IssueOutcome =
  | { kind: "issued"; invitationId: string; rawToken: string }
  | { kind: "no_round_open" }
  | { kind: "round_full" }
  | { kind: "unknown_studio" }
  | { kind: "invalid_service" }
  | { kind: "invalid_scope_dates" }
  | { kind: "invalid_weekdays" }
  /**
   * Documented lifecycle refusals, passed through by `issue_scoped_` from the
   * applied issue command it delegates to (0192, the `elsif v_issue.result in
   * (...)` branch) plus its own `already_declined_offer`.
   *
   * These were falling through the default arm as `unavailable`, which says
   * TRANSPORT FAILED / IN DOUBT. They are the opposite: the database answered,
   * definitively, and the answer is actionable. Collapsing them lost the
   * distinction between "we do not know what happened" and "the entry has
   * already been invited".
   */
  | { kind: "already_declined_offer" }
  | { kind: "already_invited" }
  | { kind: "invalid_ttl" }
  | { kind: "not_claimed" }
  | { kind: "not_found" }
  | { kind: "invalid_input" }
  | { kind: "not_authorized" }
  | Unavailable;

export type ResolvedInvitation = {
  invitationId: string;
  studioId: string;
  entryId: string;
  scope: InvitationScope;
  expiresAt: string;
  recipientContactHash: string;
};

export type ResolveOutcome =
  | { kind: "live"; invitation: ResolvedInvitation }
  | { kind: "invalid_token" }
  | { kind: "already_redeemed" }
  | { kind: "declined" }
  | { kind: "released" }
  | { kind: "expired" }
  | { kind: "unscoped" }
  | Unavailable;

export type BeginProofOutcome =
  | {
      kind: "challenge_issued";
      proofChallengeId: string;
      issuedAt: string;
      rawChallenge: string;
      expiresAt: string;
      deliveryContact: string;
      maskedContact: string;
    }
  | { kind: "invalid_token" }
  | { kind: "not_live" }
  | { kind: "invalid_input" }
  | Unavailable;

export type CompleteProofOutcome =
  | { kind: "verified"; rawCapability: string; expiresAt: string }
  | { kind: "wrong_challenge" }
  | { kind: "no_challenge" }
  | { kind: "challenge_expired" }
  | { kind: "too_many_attempts" }
  | { kind: "recipient_changed" }
  | { kind: "invalid_token" }
  | { kind: "not_live" }
  | { kind: "invalid_input" }
  | Unavailable;

declare const AUTHORIZED_BRAND: unique symbol;

export type AuthorizedBooking = {
  readonly [AUTHORIZED_BRAND]: true;
  kind: "authorized";
  invitation: ResolvedInvitation;
  rawToken: string;
};

export type BookingAuthorization =
  | AuthorizedBooking
  | { kind: "scope_refused"; reason: ScopeRefusal }
  | { kind: "wrong_studio" }
  | { kind: "recipient_mismatch" }
  | { kind: "not_live"; detail: ResolveOutcome["kind"] }
  | Unavailable;

export type RedeemOutcome =
  | { kind: "redeemed"; studioId: string; entryId: string }
  | { kind: "proof_required" }
  | { kind: "proof_expired" }
  | { kind: "proof_invalid" }
  | { kind: "invalid_token" }
  | { kind: "not_live" }
  | { kind: "invalid_input" }
  | Unavailable;

export type RevokeOutcome =
  | { kind: "released" }
  | { kind: "already_redeemed" }
  | { kind: "not_releasable" }
  | { kind: "invalid_input" }
  | { kind: "not_authorized" }
  | Unavailable;

export type ExpireOutcome =
  | { kind: "expired" }
  | { kind: "not_expired" }
  | { kind: "already_redeemed" }
  | { kind: "not_invited" }
  | { kind: "invalid_input" }
  | { kind: "not_authorized" }
  | Unavailable;

export type DeclineOutcome =
  | { kind: "declined"; entryId: string }
  | { kind: "proof_required" }
  | { kind: "proof_expired" }
  | { kind: "proof_invalid" }
  | { kind: "invalid_token" }
  | { kind: "not_live" }
  | { kind: "invalid_input" }
  | Unavailable;

export type ConversionOutcome =
  | { kind: "converted" }
  | { kind: "not_redeemed" }
  | { kind: "not_invited" }
  | { kind: "client_not_found" }
  | { kind: "invalid_input" }
  | Unavailable;

const RAW_SECRET = /^[a-f0-9]{64}$/;

function firstRow(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) return (data[0] as Record<string, unknown>) ?? null;
  if (data && typeof data === "object") return data as Record<string, unknown>;
  return null;
}

function resultOf(row: Record<string, unknown> | null): string | null {
  const r = row?.result;
  return typeof r === "string" ? r : null;
}

function str(row: Record<string, unknown> | null, k: string): string | null {
  const v = row?.[k];
  return typeof v === "string" ? v : null;
}

const DB_TIMESTAMPTZ =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function instant(row: Record<string, unknown> | null, k: string): string | null {
  const v = str(row, k);
  if (v === null) return null;
  const m = DB_TIMESTAMPTZ.exec(v);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);

  if (hour > 23 || minute > 59 || second > 59) return null;

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return Number.isFinite(Date.parse(v)) ? v : null;
}

export function maskContact(contact: string): string {
  const at = contact.indexOf("@");
  if (at <= 0) return "•••";
  const local = contact.slice(0, at);
  const domain = contact.slice(at + 1);
  const head = local.slice(0, 1);
  const dot = domain.lastIndexOf(".");
  const tld = dot >= 0 ? domain.slice(dot) : "";
  return `${head}${"•".repeat(Math.max(local.length - 1, 1))}@${"•".repeat(
    Math.max((dot >= 0 ? dot : domain.length), 1),
  )}${tld}`;
}

export async function issueScopedInvitation(input: {
  entryId: string;
  serviceId: string;
  startDate: string;
  endDate: string;
  allowedWeekdays?: number[] | null;
}): Promise<IssueOutcome> {
  const actor = await sessionActor();
  if (!actor) return { kind: "not_authorized" };

  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc(
      "issue_scoped_new_client_waitlist_invitation",
      {
        p_studio_id: actor.studioId,
        p_entry_id: input.entryId,
        p_actor_user_id: actor.actorUserId,
        p_service_id: input.serviceId,
        p_start_date: input.startDate,
        p_end_date: input.endDate,
        p_allowed_weekdays: input.allowedWeekdays ?? null,
        p_ttl_hours: WAIT_INVITATION_TTL_HOURS,
      },
    );
    if (error) return { kind: "unavailable" };
    const row = firstRow(data);
    const result = resultOf(row);
    switch (result) {
      case "issued": {
        const rawToken = str(row, "raw_token");
        const invitationId = str(row, "invitation_id");
        if (!invitationId || !rawToken || !RAW_SECRET.test(rawToken)) {
          return { kind: "unavailable" };
        }
        return { kind: "issued", invitationId, rawToken };
      }
      case "no_round_open":
      case "round_full":
      case "unknown_studio":
      case "invalid_service":
      case "invalid_scope_dates":
      case "invalid_weekdays":
      case "already_declined_offer":
      case "already_invited":
      case "invalid_ttl":
      case "not_claimed":
      case "not_found":
      case "invalid_input":
        return { kind: result };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export async function resolveInvitation(rawToken: string): Promise<ResolveOutcome> {
  if (!RAW_SECRET.test(rawToken ?? "")) return { kind: "invalid_token" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("resolve_new_client_waitlist_invitation", {
      p_raw_token: rawToken,
    });
    if (error) return { kind: "unavailable" };
    const row = firstRow(data);
    const result = resultOf(row);
    if (result === "live") {
      const invitationId = str(row, "invitation_id");
      const studioId = str(row, "studio_id");
      const entryId = str(row, "entry_id");
      const serviceId = str(row, "scope_service_id");
      const startDate = str(row, "scope_start_date");
      const endDate = str(row, "scope_end_date");
      const expiresAt = str(row, "expires_at");
      const recipientContactHash = str(row, "recipient_contact_hash");
      const rawWeekdays = row?.scope_allowed_weekdays;
      const weekdaysReadable =
        (rawWeekdays === null || Array.isArray(rawWeekdays)) &&
        (!Array.isArray(rawWeekdays) ||
          rawWeekdays.every(
            (n) =>
              typeof n === "number" ||
              (typeof n === "string" && /^\s*\d+\s*$/.test(n)),
          ));
      const allowedWeekdays = Array.isArray(rawWeekdays)
        ? rawWeekdays.map((n) => Number(n))
        : null;
      if (
        !invitationId || !studioId || !entryId || !serviceId ||
        !startDate || !endDate || !expiresAt || !recipientContactHash ||
        !weekdaysReadable
      ) {
        return { kind: "unavailable" };
      }
      return {
        kind: "live",
        invitation: {
          invitationId, studioId, entryId, expiresAt, recipientContactHash,
          scope: { serviceId, startDate, endDate, allowedWeekdays },
        },
      };
    }
    switch (result) {
      case "invalid_token":
      case "already_redeemed":
      case "declined":
      case "released":
      case "expired":
      case "unscoped":
        return { kind: result };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export async function beginRecipientProof(
  rawToken: string,
  ttlMinutes = 15,
): Promise<BeginProofOutcome> {
  if (!RAW_SECRET.test(rawToken ?? "")) return { kind: "invalid_token" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("begin_waitlist_invitation_proof", {
      p_raw_token: rawToken,
      p_ttl_minutes: ttlMinutes,
    });
    if (error) return { kind: "unavailable" };
    const row = firstRow(data);
    const result = resultOf(row);
    if (result === "challenge_issued") {
      const deliveryContact = str(row, "delivery_contact");
      const expiresAt = str(row, "expires_at");
      const rawChallenge = str(row, "raw_challenge");
      const proofChallengeId = str(row, "challenge_id");
      const issuedAt = instant(row, "issued_at");
      if (
          !deliveryContact ||
          !expiresAt ||
          !rawChallenge ||
        !RAW_SECRET.test(rawChallenge) ||
          !proofChallengeId ||
          !issuedAt
        ) {
        return { kind: "unavailable" };
      }
      return {
        kind: "challenge_issued",
        proofChallengeId,
        issuedAt,
        rawChallenge,
        expiresAt,
        deliveryContact,
        maskedContact: maskContact(deliveryContact),
      };
    }
    switch (result) {
      case "invalid_token":
      case "not_live":
      case "invalid_input":
        return { kind: result };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export async function completeRecipientProof(
  rawToken: string,
  rawChallenge: string,
): Promise<CompleteProofOutcome> {
  if (!RAW_SECRET.test(rawToken ?? "")) return { kind: "invalid_token" };
  if (!RAW_SECRET.test(rawChallenge ?? "")) return { kind: "invalid_input" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("complete_waitlist_invitation_proof", {
      p_raw_token: rawToken,
      p_raw_challenge: rawChallenge,
    });
    if (error) return { kind: "unavailable" };
    const row = firstRow(data);
    const result = resultOf(row);
    if (result === "verified") {
      const rawCapability = str(row, "raw_capability");
      const expiresAt = str(row, "expires_at");
      if (!rawCapability || !RAW_SECRET.test(rawCapability) || !expiresAt) {
        return { kind: "unavailable" };
      }
      return { kind: "verified", rawCapability, expiresAt };
    }
    switch (result) {
      case "wrong_challenge":
      case "no_challenge":
      case "challenge_expired":
      case "too_many_attempts":
      case "recipient_changed":
      case "invalid_token":
      case "not_live":
      case "invalid_input":
        return { kind: result };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export async function authorizeInvitationForBooking(input: {
  rawToken: string;
  studioId: string;
  studioTimezone: string;
  requestedServiceId: string;
  requestedStartsAt: Date;
  submittedEmail: string;
}): Promise<BookingAuthorization> {
  const resolved = await resolveInvitation(input.rawToken);
  if (resolved.kind === "unavailable") return { kind: "unavailable" };
  if (resolved.kind !== "live") return { kind: "not_live", detail: resolved.kind };

  const inv = resolved.invitation;

  if (inv.studioId !== input.studioId) return { kind: "wrong_studio" };

  if (!hashEquals(contactHash(input.submittedEmail), inv.recipientContactHash)) {
    return { kind: "recipient_mismatch" };
  }

  const decision = evaluateInvitationScope({
    scope: inv.scope,
    requestedServiceId: input.requestedServiceId,
    requestedStartsAt: input.requestedStartsAt,
    studioTimezone: input.studioTimezone,
    localDateString,
    localDayOfWeek,
  });
  if (!decision.ok) return { kind: "scope_refused", reason: decision.reason };

  return {
    kind: "authorized",
    invitation: inv,
    rawToken: input.rawToken,
  } as AuthorizedBooking;
}

export async function consumeInvitationForBooking(
  authorization: AuthorizedBooking,
  rawCapability: string,
): Promise<RedeemOutcome> {
  const rawToken = authorization.rawToken;
  if (!RAW_SECRET.test(rawToken ?? "")) return { kind: "invalid_token" };
  if (!RAW_SECRET.test(rawCapability ?? "")) return { kind: "proof_invalid" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc(
      "redeem_new_client_waitlist_invitation_verified",
      { p_raw_token: rawToken, p_raw_capability: rawCapability },
    );
    if (error) return { kind: "unavailable" };
    const row = firstRow(data);
    const result = resultOf(row);
    if (result === "redeemed") {
      const studioId = str(row, "studio_id");
      const entryId = str(row, "entry_id");
      if (!studioId || !entryId) return { kind: "unavailable" };
      return { kind: "redeemed", studioId, entryId };
    }
    switch (result) {
      case "proof_required":
      case "proof_expired":
      case "proof_invalid":
      case "invalid_token":
      case "not_live":
      case "invalid_input":
        return { kind: result };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export async function declineInvitation(input: {
  rawToken: string;
  rawCapability: string;
}): Promise<DeclineOutcome> {
  if (!RAW_SECRET.test(input.rawToken ?? "")) return { kind: "invalid_token" };
  if (!RAW_SECRET.test(input.rawCapability ?? "")) return { kind: "proof_invalid" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("decline_new_client_waitlist_invitation", {
      p_raw_token: input.rawToken,
      p_raw_capability: input.rawCapability,
    });
    if (error) return { kind: "unavailable" };
    const row = firstRow(data);
    const result = resultOf(row);
    if (result === "declined") {
      const entryId = str(row, "entry_id");
      if (!entryId) return { kind: "unavailable" };
      return { kind: "declined", entryId };
    }
    switch (result) {
      case "proof_required":
      case "proof_expired":
      case "proof_invalid":
      case "invalid_token":
      case "not_live":
      case "invalid_input":
        return { kind: result };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export type TimesUnsuitableOutcome =
  | { kind: "returned_to_waiting" }
  | { kind: "invalid_note" }
  | { kind: "proof_required" }
  | { kind: "proof_expired" }
  | { kind: "proof_invalid" }
  | { kind: "invalid_token" }
  | { kind: "not_live" }
  | { kind: "invalid_input" }
  | Unavailable;

export async function declineTimesUnsuitable(input: {
  rawToken: string;
  rawCapability: string;
  note: string | null;
}): Promise<TimesUnsuitableOutcome> {
  if (!RAW_SECRET.test(input.rawToken ?? "")) return { kind: "invalid_token" };
  if (!RAW_SECRET.test(input.rawCapability ?? "")) return { kind: "proof_invalid" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("decline_waitlist_invitation_times_unsuitable", {
      p_raw_token: input.rawToken,
      p_raw_capability: input.rawCapability,
      p_note: input.note,
    });
    if (error) return { kind: "unavailable" };
    switch (data) {
      case "returned_to_waiting":
      case "invalid_note":
      case "proof_required":
      case "proof_expired":
      case "proof_invalid":
      case "invalid_token":
      case "not_live":
      case "invalid_input":
        return { kind: data };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export type DeclineWithAnswersOutcome =
  | { kind: "declined"; invitationId: string }
  | { kind: "already_declined" }
  | { kind: "invalid_input" }
  | { kind: "invalid_token" }
  | { kind: "not_live" }
  | { kind: "proof_required" }
  | { kind: "proof_expired" }
  | { kind: "proof_invalid" }
  | Unavailable;

export async function declineWithAnswers(input: {
  rawToken: string;
  rawCapability: string;
  whyNotWork: string;
  betterTimes: string;
}): Promise<DeclineWithAnswersOutcome> {
  if (!RAW_SECRET.test(input.rawToken ?? "")) return { kind: "invalid_token" };
  if (!RAW_SECRET.test(input.rawCapability ?? "")) return { kind: "proof_invalid" };
  try {
    const { data, error } = await createAdminClient().rpc("decline_waitlist_invitation_with_answers", {
      p_raw_token: input.rawToken,
      p_raw_capability: input.rawCapability,
      p_why_not_work: input.whyNotWork,
      p_better_times: input.betterTimes,
    });
    if (error || !Array.isArray(data) || data.length !== 1) return { kind: "unavailable" };
    const row = data[0] as { result?: unknown; invitation_id?: unknown };
    switch (row.result) {
      case "declined":
        return typeof row.invitation_id === "string" && row.invitation_id.length > 0
          ? { kind: "declined", invitationId: row.invitation_id }
          : { kind: "unavailable" };
      case "already_declined":
      case "invalid_input":
      case "invalid_token":
      case "not_live":
      case "proof_required":
      case "proof_expired":
      case "proof_invalid":
        return { kind: row.result };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export type WithdrawalOutcome =
  | { kind: "recorded" }
  | { kind: "proof_required" }
  | { kind: "proof_expired" }
  | { kind: "proof_invalid" }
  | { kind: "invalid_token" }
  | Unavailable;

export async function requestWithdrawal(input: { rawToken: string; rawCapability: string }): Promise<WithdrawalOutcome> {
  if (!RAW_SECRET.test(input.rawToken ?? "")) return { kind: "invalid_token" };
  if (!RAW_SECRET.test(input.rawCapability ?? "")) return { kind: "proof_invalid" };
  try {
    const { data, error } = await createAdminClient().rpc("request_waitlist_withdrawal", {
      p_raw_token: input.rawToken,
      p_raw_capability: input.rawCapability,
    });
    if (error || !Array.isArray(data) || data.length !== 1) return { kind: "unavailable" };
    const result = (data[0] as { result?: unknown }).result;
    return result === "recorded" || result === "proof_required" || result === "proof_expired" || result === "proof_invalid"
      ? { kind: result }
      : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

async function sessionActor(): Promise<{ studioId: string; actorUserId: string } | null> {
  try {
    const ctx = await getCurrentPractitionerWithStudio();
    const studioId = ctx.studio.id;
    const actorUserId = ctx.practitioner.user_id;
    if (!studioId || !actorUserId) return null;
    return { studioId, actorUserId };
  } catch {
    return null;
  }
}

function scalarCode(data: unknown): string | null {
  if (typeof data === "string") return data;
  const row = firstRow(data);
  if (!row) return null;
  const values = Object.values(row);
  const only = values.length === 1 ? values[0] : row.result;
  return typeof only === "string" ? only : null;
}

export async function revokeInvitation(input: { entryId: string }): Promise<RevokeOutcome> {
  const actor = await sessionActor();
  if (!actor) return { kind: "not_authorized" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("release_new_client_waitlist_entry", {
      p_studio_id: actor.studioId,
      p_entry_id: input.entryId,
      p_actor_user_id: actor.actorUserId,
    });
    if (error) return { kind: "unavailable" };
    switch (scalarCode(data)) {
      case "released":
        return { kind: "released" };
      case "already_redeemed":
      case "not_releasable":
      case "invalid_input":
        return { kind: scalarCode(data) as "already_redeemed" | "not_releasable" | "invalid_input" };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export async function expireInvitation(input: { entryId: string }): Promise<ExpireOutcome> {
  const actor = await sessionActor();
  if (!actor) return { kind: "not_authorized" };
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("expire_new_client_waitlist_invitation", {
      p_studio_id: actor.studioId,
      p_entry_id: input.entryId,
      p_actor_user_id: actor.actorUserId,
    });
    if (error) return { kind: "unavailable" };
    const code = scalarCode(data);
    switch (code) {
      case "expired":
      case "not_expired":
      case "already_redeemed":
      case "not_invited":
      case "invalid_input":
        return { kind: code };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export async function recordInvitationConversion(input: {
  studioId: string;
  entryId: string;
  clientId: string;
}): Promise<ConversionOutcome> {
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("record_new_client_waitlist_conversion", {
      p_studio_id: input.studioId,
      p_entry_id: input.entryId,
      p_client_id: input.clientId,
    });
    if (error) return { kind: "unavailable" };
    const code = scalarCode(data);
    switch (code) {
      case "converted":
      case "not_redeemed":
      case "not_invited":
      case "client_not_found":
      case "invalid_input":
        return { kind: code };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}
