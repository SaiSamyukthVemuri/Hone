"use server";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { clearLifecycleNotice } from "@/lib/waitlist/lifecycle-notice-cookie";
import { redirect } from "next/navigation";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { readEntryStatus } from "@/lib/waitlist/entry-status-readback";
import {
  LIFECYCLE_NOTICE_COOKIE,
  LIFECYCLE_NOTICE_MAX_AGE_SECONDS,
  STALE_STATE_NOTICES,
  lifecycleNoticeKey,
  type LifecycleNoticeAction,
} from "@/lib/waitlist/lifecycle-notice";

type RemoveWaitlistEntryResult =
  | "removed"
  | "not_found"
  | "already_removed"
  | "release_required"
  | "not_removable"
  | "not_owner"
  | "not_a_member"
  | "invalid_input";

const REFUSAL_MESSAGES: Readonly<
  Record<Exclude<RemoveWaitlistEntryResult, "removed" | "invalid_input">, string>
> = {
  not_found: STALE_STATE_NOTICES["remove.not_found"],
  already_removed: STALE_STATE_NOTICES["remove.already_removed"],
  release_required: STALE_STATE_NOTICES["remove.release_required"],
  not_removable: STALE_STATE_NOTICES["remove.not_removable"],
  not_owner: "Only studio owners can change the waitlist.",
  not_a_member: "Only studio owners can change the waitlist.",
};

export async function removeWaitlistEntryAction(formData: FormData): Promise<void> {
  await clearLifecycleNotice();
  const entryId = formData.get("entry_id");
  if (typeof entryId !== "string" || !entryId) {
    throw new Error("Missing waitlist entry.");
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new Error("Only studio owners can change the waitlist.");
  }
  const actorUserId = practitioner.user_id;
  if (!actorUserId) {
    throw new Error("Could not identify the signed-in practitioner.");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("remove_new_client_waitlist_entry", {
    p_studio_id: studio.id,
    p_entry_id: entryId,
    p_actor_user_id: actorUserId,
  });

  if (!error && data === "removed") {
    revalidatePath(WAITLIST_PATH);
    await redirectWithNotice("remove.removed");
  }

  const outcome =
    error?.code ?? (typeof data === "string" ? data : "unknown");
  const staleKey = !error && typeof data === "string" ? lifecycleNoticeKey("remove", data) : null;
  if (staleKey) {
    console.warn(
      JSON.stringify({
        event: "waitlist_remove_failed",
        studioId: studio.id,
        outcome,
        timestamp: new Date().toISOString(),
      }),
    );
    revalidatePath(WAITLIST_PATH);
    await redirectWithNotice(staleKey);
  }

  console.error(
    JSON.stringify({
      event: "waitlist_remove_failed",
      studioId: studio.id,
      outcome,
      timestamp: new Date().toISOString(),
    }),
  );
  if (!error && typeof data === "string" && (data === "invalid_input" || data in REFUSAL_MESSAGES)) {
    throw new Error(
      REFUSAL_MESSAGES[data as keyof typeof REFUSAL_MESSAGES] ?? "Could not remove that entry. Please try again.",
    );
  }
  const back = await readEntryStatus(studio.id, entryId);
  if (back.known && back.status === "removed") {
    revalidatePath(WAITLIST_PATH);
    await redirectWithNotice("remove.removed");
  }
  if (!back.known || back.status === null) {
    revalidatePath(WAITLIST_PATH);
    await redirectWithNotice("remove.unconfirmed");
  }
  throw new Error("Could not remove that entry. Please try again.");
}

type OwnerResolutionResult = "not_owner" | "not_a_member" | "invalid_input";

const AUTHORITY_REFUSALS = {
  not_owner: "Only studio owners can change the waitlist.",
  not_a_member: "Only studio owners can change the waitlist.",
} as const;

async function redirectWithNotice(key: string): Promise<never> {
  const jar = await cookies();
  jar.set(LIFECYCLE_NOTICE_COOKIE, key, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: WAITLIST_PATH,
    maxAge: LIFECYCLE_NOTICE_MAX_AGE_SECONDS,
  });
  redirect(WAITLIST_PATH);
}

async function runEntryLifecycleCommand(options: {
  action: LifecycleNoticeAction;
  rpc: string;
  entryId: string;
  successCode: string | readonly string[];
  event: string;
  refusals: Readonly<Record<string, string>>;
  genericError: string;
}): Promise<void> {
  await clearLifecycleNotice();
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new Error("Only studio owners can change the waitlist.");
  }
  const actorUserId = practitioner.user_id;
  if (!actorUserId) {
    throw new Error("Could not identify the signed-in practitioner.");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc(options.rpc, {
    p_studio_id: studio.id,
    p_entry_id: options.entryId,
    p_actor_user_id: actorUserId,
  });

  const succeeded =
    typeof options.successCode === "string"
      ? [options.successCode]
      : options.successCode;
  if (error || typeof data !== "string" || !succeeded.includes(data)) {
    const outcome = error?.code ?? (typeof data === "string" ? data : "unknown");
    const staleKey = !error && typeof data === "string" ? lifecycleNoticeKey(options.action, data) : null;
    if (staleKey) {
      console.warn(
        JSON.stringify({
          event: options.event,
          studioId: studio.id,
          outcome,
          timestamp: new Date().toISOString(),
        }),
      );
    } else {
      console.error(
        JSON.stringify({
          event: options.event,
          studioId: studio.id,
          outcome,
          timestamp: new Date().toISOString(),
        }),
      );
    }
    if (staleKey) {
      revalidatePath(WAITLIST_PATH);
      await redirectWithNotice(staleKey);
    }
    const known = typeof data === "string" ? options.refusals[data] : undefined;
    throw new Error(known ?? options.genericError);
  }

  if (options.rpc === "close_unbooked_new_client_waitlist_invitation") {
    const { error: resolveError } = await admin.rpc("resolve_waitlist_invitation_followup", {
      p_studio_id: studio.id,
      p_entry_id: options.entryId,
      p_actor_user_id: actorUserId,
    });
    if (resolveError) {
      console.error(
        JSON.stringify({
          event: "waitlist_followup_resolve_failed",
          studioId: studio.id,
          outcome: dbErrorCode(resolveError),
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }

  revalidatePath(WAITLIST_PATH);
}

function requiredEntryId(formData: FormData): string {
  const entryId = formData.get("entry_id");
  if (typeof entryId !== "string" || !entryId) {
    throw new Error("Missing waitlist entry.");
  }
  return entryId;
}

type ClaimEntryResult = "claimed" | "not_found" | "not_waiting" | OwnerResolutionResult;

const CLAIM_REFUSALS: Readonly<
  Record<Exclude<ClaimEntryResult, "claimed" | "invalid_input">, string>
> = {
  not_found: STALE_STATE_NOTICES["claim.not_found"],
  not_waiting: STALE_STATE_NOTICES["claim.not_waiting"],
  ...AUTHORITY_REFUSALS,
};

export async function claimWaitlistEntryAction(formData: FormData): Promise<void> {
  await runEntryLifecycleCommand({
    action: "claim",
    rpc: "claim_new_client_waitlist_entry",
    entryId: requiredEntryId(formData),
    successCode: "claimed",
    event: "waitlist_claim_failed",
    refusals: CLAIM_REFUSALS,
    genericError: "Could not claim that entry. Please try again.",
  });
}

type ReleaseEntryResult =
  | "released"
  | "already_redeemed"
  | "not_releasable"
  | OwnerResolutionResult;

const RELEASE_REFUSALS: Readonly<
  Record<Exclude<ReleaseEntryResult, "released" | "invalid_input">, string>
> = {
  already_redeemed: STALE_STATE_NOTICES["release.already_redeemed"],
  not_releasable: STALE_STATE_NOTICES["release.not_releasable"],
  ...AUTHORITY_REFUSALS,
};

export async function releaseWaitlistEntryAction(formData: FormData): Promise<void> {
  await runEntryLifecycleCommand({
    action: "release",
    rpc: "release_new_client_waitlist_entry",
    entryId: requiredEntryId(formData),
    successCode: "released",
    event: "waitlist_release_failed",
    refusals: RELEASE_REFUSALS,
    genericError: "Could not release that entry. Please try again.",
  });
}

type ExpireInvitationResult =
  | "expired"
  | "already_redeemed"
  | "not_invited"
  | "not_expired"
  | OwnerResolutionResult;

const EXPIRE_REFUSALS: Readonly<
  Record<Exclude<ExpireInvitationResult, "expired" | "invalid_input">, string>
> = {
  already_redeemed: STALE_STATE_NOTICES["expire.already_redeemed"],
  not_invited: STALE_STATE_NOTICES["expire.not_invited"],
  not_expired: STALE_STATE_NOTICES["expire.not_expired"],
  ...AUTHORITY_REFUSALS,
};

export async function expireWaitlistInvitationAction(formData: FormData): Promise<void> {
  await runEntryLifecycleCommand({
    action: "expire",
    rpc: "expire_new_client_waitlist_invitation",
    entryId: requiredEntryId(formData),
    successCode: "expired",
    event: "waitlist_expire_failed",
    refusals: EXPIRE_REFUSALS,
    genericError: "Could not expire that invitation. Please try again.",
  });
}

type RequeueEntryResult =
  | "requeued"
  | "already_active"
  | "not_requeueable"
  // 0200 (WAIT-P1-EXIT). A spent cycle does not go back in the queue: returning
  // an entry that already holds a REDEEMED invitation to the active set would
  // let one entry acquire a second redeemed invitation, which the booking
  // command reads as `scope_ambiguous`. Unreachable before 0200, because
  // nothing could put a redeemed entry into `released` or `expired`.
  | "already_redeemed"
  | OwnerResolutionResult;

const REQUEUE_REFUSALS: Readonly<
  Record<Exclude<RequeueEntryResult, "requeued" | "invalid_input">, string>
> = {
  already_active: STALE_STATE_NOTICES["requeue.already_active"],
  not_requeueable: STALE_STATE_NOTICES["requeue.not_requeueable"],
  already_redeemed: STALE_STATE_NOTICES["requeue.already_redeemed"],
  ...AUTHORITY_REFUSALS,
};

export async function requeueWaitlistEntryAction(formData: FormData): Promise<void> {
  await runEntryLifecycleCommand({
    action: "requeue",
    rpc: "requeue_new_client_waitlist_entry",
    entryId: requiredEntryId(formData),
    successCode: "requeued",
    event: "waitlist_requeue_failed",
    refusals: REQUEUE_REFUSALS,
    genericError: "Could not return that entry to the queue. Please try again.",
  });
}

type CloseUnbookedInvitationResult =
  | "closed"
  | "not_found"
  | "not_invited"
  | "not_redeemed"
  | "already_booked"
  | "already_closed"
  | OwnerResolutionResult;

const CLOSE_REFUSALS: Readonly<
  Record<Exclude<CloseUnbookedInvitationResult, "closed" | "invalid_input">, string>
> = {
  not_found: STALE_STATE_NOTICES["close.not_found"],
  not_invited: STALE_STATE_NOTICES["close.not_invited"],
  not_redeemed: STALE_STATE_NOTICES["close.not_redeemed"],
  already_booked: STALE_STATE_NOTICES["close.already_booked"],
  already_closed: STALE_STATE_NOTICES["close.already_closed"],
  ...AUTHORITY_REFUSALS,
};

export async function closeUnbookedWaitlistInvitationAction(
  formData: FormData,
): Promise<void> {
  await runEntryLifecycleCommand({
    action: "close",
    rpc: "close_unbooked_new_client_waitlist_invitation",
    entryId: requiredEntryId(formData),
    successCode: "closed",
    event: "waitlist_close_unbooked_failed",
    refusals: CLOSE_REFUSALS,
    genericError: "Could not close that invitation. Please try again.",
  });
}

const CLAIM_COUNT_MIN = 1;
const CLAIM_COUNT_MAX = 25;

type ClaimManyResult = "claimed" | "invalid_count" | OwnerResolutionResult;

const CLAIM_MANY_REFUSALS: Readonly<
  Record<Exclude<ClaimManyResult, "claimed" | "invalid_input">, string>
> = {
  invalid_count: `Choose between ${CLAIM_COUNT_MIN} and ${CLAIM_COUNT_MAX} people.`,
  ...AUTHORITY_REFUSALS,
};

export async function claimNextWaitlistEntriesAction(formData: FormData): Promise<void> {
  await clearLifecycleNotice();
  const raw = formData.get("count");
  const count = typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(count) || count < CLAIM_COUNT_MIN || count > CLAIM_COUNT_MAX) {
    throw new Error(CLAIM_MANY_REFUSALS.invalid_count);
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new Error("Only studio owners can change the waitlist.");
  }
  const actorUserId = practitioner.user_id;
  if (!actorUserId) {
    throw new Error("Could not identify the signed-in practitioner.");
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("claim_new_client_waitlist_entries", {
    p_studio_id: studio.id,
    p_actor_user_id: actorUserId,
    p_count: count,
  });

  const rows = Array.isArray(data) ? (data as Array<{ result?: unknown }>) : null;
  const refused = rows?.find(
    (r) => typeof r.result === "string" && r.result !== "claimed",
  );

  if (error || rows === null || refused) {
    const outcome =
      error?.code ?? (typeof refused?.result === "string" ? refused.result : "unknown");
    console.error(
      JSON.stringify({
        event: "waitlist_claim_next_failed",
        studioId: studio.id,
        outcome,
        requested: count,
        timestamp: new Date().toISOString(),
      }),
    );
    const known =
      typeof refused?.result === "string"
        ? CLAIM_MANY_REFUSALS[refused.result as keyof typeof CLAIM_MANY_REFUSALS]
        : undefined;
    throw new Error(known ?? "Could not claim the next entries. Please try again.");
  }

  revalidatePath(WAITLIST_PATH);
}
