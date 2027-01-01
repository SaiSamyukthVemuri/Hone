import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WaitlistSendOutcome } from "./new-client-waitlist-send";
import type { EmailSendResult } from "./send-appointment";
import { localRefusal } from "./send-refusals";

type AppointmentScope = {
  studioId: string;
  subjectId: string;
  clientId: string;
  startsAt: string;
  purpose: "appointment_confirmation" | "appointment_cancellation" | "appointment_reschedule";
};
type WaitlistScope = {
  studioId: string;
  subjectId: string;
  purpose: "waitlist_join_acknowledgement" | "waitlist_invitation";
};
export type ConfirmationRecoveryProof = {
  reason: "outside_sender_scope" | "destination_blocked" | "terminal";
  phone: string;
  phoneHashes: ReadonlyArray<{ key_id: string; hash: string }>;
  keyIds: readonly string[];
};
type Claim = { id: string } | "unavailable" | "closed";
type Settlement = "accepted" | "unknown" | "refused" | "skipped";
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);

async function bounded<T>(call: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Notice unavailable")), 2_500);
    });
    return await Promise.race([call, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function claim(
  admin: SupabaseClient,
  scope: AppointmentScope | WaitlistScope,
  recipient: string,
  proof: ConfirmationRecoveryProof | null = null,
): Promise<Claim> {
  try {
    const { data, error } = await bounded(admin.rpc("claim_client_notice_email", {
      p_studio_id: scope.studioId,
      p_subject_id: scope.subjectId,
      p_purpose: scope.purpose,
      p_recipient: recipient,
      p_client_id: "clientId" in scope ? scope.clientId : null,
      p_starts_at: "startsAt" in scope ? scope.startsAt : null,
      p_recovery: proof?.reason ?? null,
      p_phone: proof?.phone ?? null,
      p_phone_hashes: proof?.phoneHashes ?? null,
      p_key_ids: proof?.keyIds ?? null,
    }));
    if (error !== null) return "unavailable";
    if (!data || !validId(data.id) || data.recovery !== (proof !== null)) return "closed";
    return { id: data.id };
  } catch {
    return "unavailable";
  }
}

async function settle(admin: SupabaseClient, id: string, outcome: Settlement, receipt?: string) {
  const accepted = outcome === "accepted" && validId(receipt);
  try {
    await bounded(admin.rpc("settle_email_message", {
      p_message_id: id,
      p_outcome: outcome === "accepted" && !accepted ? "unknown" : outcome,
      p_provider_email_id: accepted ? receipt : null,
      p_provider_error: null,
      p_skip_reason: outcome === "skipped" ? "email_unavailable" : null,
    }));
  } catch {
    // Constraint: a lost receipt never releases the slot.
  }
}

type Handoff = (key: string) => Promise<EmailSendResult>;
const unconfirmed = (): EmailSendResult => ({ ok: false, error: "unknown", retryable: false });
const withheld = (notice: "closed" | "unavailable"): EmailSendResult => ({ ok: false, error: "unknown", retryable: false, notice });

async function deliver(admin: SupabaseClient, id: string, send: Handoff): Promise<EmailSendResult> {
  let result: EmailSendResult;
  try {
    result = await send("hone-client-notice-v1/" + id);
  } catch {
    result = unconfirmed();
  }
  if (result.ok) await settle(admin, id, "accepted", result.messageId);
  else if (result.error === "not_configured" || result.error === "no_recipient" || result.error === "invalid_recipient")
    await settle(admin, id, "skipped");
  else await settle(admin, id, result.definiteNoticeRefusal ? "refused" : "unknown");
  return result;
}

export type ClientNotice = ReturnType<typeof clientNotice>;

export function clientNotice(admin: SupabaseClient, original: AppointmentScope) {
  const scope = { ...original };
  let used = false;
  let pending: { to: string; send: Handoff } | null = null;
  return {
    async send(to: string, send: Handoff): Promise<EmailSendResult> {
      if (used) return withheld("closed");
      used = true;
      const slot = await claim(admin, scope, to);
      if (typeof slot !== "string") return deliver(admin, slot.id, send);
      // Security: retain only the original approved notice if no provider call was made.
      if (slot === "unavailable" && scope.purpose === "appointment_confirmation") pending = { to, send };
      return withheld(slot);
    },
    async recover(readProof: () => ConfirmationRecoveryProof | null, report?: (result: EmailSendResult) => void): Promise<boolean> {
      const queued = pending;
      pending = null;
      if (!queued) return false;
      let proof: ConfirmationRecoveryProof | null;
      try {
        proof = readProof();
        if (!proof?.reason || !proof.phone || !proof.phoneHashes.length ||
            proof.phoneHashes.length !== proof.keyIds.length) return false;
      } catch {
        return false;
      }
      const slot = await claim(admin, scope, queued.to, proof);
      if (typeof slot === "string") return false;
      const result = await deliver(admin, slot.id, queued.send);
      report?.(result);
      if (!result.ok) return false;
      try {
        const { recordEmailResult } = await import("./send-appointment");
        await bounded(recordEmailResult(admin, scope.subjectId, "confirmation", true));
      } catch {
        // Constraint: the immutable claim still prevents a duplicate.
      }
      return true;
    },
  };
}

export async function sendWaitlistNotice(
  admin: SupabaseClient,
  scope: WaitlistScope,
  to: string,
  send: () => Promise<WaitlistSendOutcome>,
): Promise<WaitlistSendOutcome> {
  const slot = await claim(admin, scope, to);
  if (slot === "unavailable") {
    try {
      const { recordOpsAlert } = await import("@/lib/ops/alerts");
      await recordOpsAlert({
        severity: "warning",
        event: "waitlist_client_email_not_sent",
        message: "A waitlist email was not sent because its delivery slot could not be claimed.",
        studioId: scope.studioId,
        route: "lib/email/client-notice",
        safeDetails: { purpose: scope.purpose, reason: "notice_unavailable" },
      });
    } catch {
    }
    return localRefusal("notice_unavailable");
  }
  if (slot === "closed") return { status: "ambiguous", reason: "notice_unconfirmed" };
  let result: WaitlistSendOutcome;
  try {
    result = await send();
  } catch {
    result = { status: "ambiguous", reason: "timeout" };
  }
  if (result.status === "accepted") await settle(admin, slot.id, "accepted", result.messageId);
  else if (result.status === "rejected" && result.code === "not_configured") await settle(admin, slot.id, "skipped");
  else if (result.status === "rejected")
    await settle(admin, slot.id, "refused");
  else await settle(admin, slot.id, "unknown");
  return result;
}
