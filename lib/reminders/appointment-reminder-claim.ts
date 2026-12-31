import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export type ReminderChannel = "email" | "sms";
export type AppointmentReminderKind = "reminder_24h" | "reminder_2h";

export type HeldReminderClaim = {
  appointmentId: string;
  channel: ReminderChannel;
  kind: AppointmentReminderKind;
  startsAtIso: string;
  startsAt: Date;
  generation: number;
  claimToken: string;
};

export type ReminderClaimRefusal =
  | "not_claimed"
  | "not_confirmed"
  | "outside_window"
  | "not_found"
  | "invalid_input"
  | "already_delivered";

export type ReminderClaimOutcome =
  | { result: "claimed"; claim: HeldReminderClaim }
  | { result: ReminderClaimRefusal }
  | { result: "unavailable" };

const REFUSALS = new Set<string>([
  "not_claimed",
  "not_confirmed",
  "outside_window",
  "not_found",
  "invalid_input",
  "already_delivered",
]);

function diagnostic(event: string, channel: ReminderChannel, kind: AppointmentReminderKind): void {
  try {
    console.error(JSON.stringify({ event, channel, kind, timestamp: new Date().toISOString() }));
  } catch { }
}

export async function claimAppointmentReminder(
  admin: SupabaseClient,
  input: {
    appointmentId: string;
    channel: ReminderChannel;
    kind: AppointmentReminderKind;
    windowStartIso: string;
    windowEndIso: string;
  },
): Promise<ReminderClaimOutcome> {
  try {
    const { data, error } = await admin.rpc("claim_appointment_reminder_v2", {
      p_appointment_id: input.appointmentId,
      p_channel: input.channel,
      p_kind: input.kind,
      p_window_start: input.windowStartIso,
      p_window_end: input.windowEndIso,
    });
    if (error) {
      diagnostic("claim_appointment_reminder_failed", input.channel, input.kind);
      return { result: "unavailable" };
    }
    const row = (Array.isArray(data) ? data[0] : data) as
      | { result?: unknown; starts_at?: unknown; generation?: unknown; claim_token?: unknown }
      | null;
    if (row?.result === "claimed") {
      const startsAtIso = typeof row.starts_at === "string" ? row.starts_at : "";
      const startsAt = new Date(startsAtIso);
      const generation =
        typeof row.generation === "number" || (typeof row.generation === "string" && row.generation !== "")
          ? Number(row.generation)
          : Number.NaN;
      // Constraint: keep the claim token as the exact string the database sent; a Date would drop its microseconds.
      const claimToken = typeof row.claim_token === "string" ? row.claim_token : "";
      if (Number.isNaN(startsAt.getTime()) || !Number.isSafeInteger(generation) || generation < 0 || !claimToken.trim()) {
        return { result: "unavailable" };
      }
      return {
        result: "claimed",
        claim: {
          appointmentId: input.appointmentId,
          channel: input.channel,
          kind: input.kind,
          startsAtIso,
          startsAt,
          generation,
          claimToken,
        },
      };
    }
    if (typeof row?.result === "string" && REFUSALS.has(row.result)) {
      return { result: row.result as ReminderClaimRefusal };
    }
    return { result: "unavailable" };
  } catch {
    diagnostic("claim_appointment_reminder_failed", input.channel, input.kind);
    return { result: "unavailable" };
  }
}

export async function reminderClaimIsCurrent(
  admin: SupabaseClient,
  claim: HeldReminderClaim,
): Promise<"current" | "superseded" | "unavailable"> {
  try {
    const { data, error } = await admin.rpc("appointment_reminder_claim_is_current", {
      p_appointment_id: claim.appointmentId,
      p_channel: claim.channel,
      p_kind: claim.kind,
      p_generation: claim.generation,
      p_claim_token: claim.claimToken,
      p_starts_at: claim.startsAtIso,
    });
    if (error || typeof data !== "boolean") return "unavailable";
    return data ? "current" : "superseded";
  } catch {
    return "unavailable";
  }
}

export async function beginReminderHandoff(
  admin: SupabaseClient,
  claim: HeldReminderClaim,
  target: {
    studioId: string; clientId: string; destination: string; timezone: string | null;
    intakeOnly: boolean; sender?: string; sharedRoute?: "listed" | "counted";
  },
): Promise<"current" | "superseded" | "unavailable"> {
  if (!target.clientId || !target.studioId || !target.destination) return "unavailable";
  try {
    const digest = (value: string) => createHash("sha256").update(claim.appointmentId + "\n" + value).digest("hex");
    let evidence;
    if (claim.channel === "sms") {
      if (!target.sender || !/^\+[1-9]\d{7,14}$/.test(target.sender)) return "unavailable";
      const [{ ledgerPhoneMode }, { sharedNumberReach }] = await Promise.all([
        import("@/lib/sms/phone-hash-core"), import("@/lib/sms/consent-ledger"),
      ]);
      const mode = ledgerPhoneMode(target.destination);
      if (!mode.ok || mode.hashed?.p_phone_hashes.length === 0) return "unavailable";
      const shared = sharedNumberReach();
      if (target.sharedRoute !== undefined && (
        (target.sharedRoute !== "listed" && target.sharedRoute !== "counted") ||
        shared === "unknown" || (typeof shared === "object" && shared.number !== target.sender)
      )) return "unavailable";
      evidence = {
        p_sender_digest: (target.sharedRoute ? target.sharedRoute + ":" : "") + digest(target.sender),
        p_shared_digest: typeof shared === "object" ? digest(shared.number) : shared,
        p_phone_hashes: mode.hashed?.p_phone_hashes ?? null,
        p_key_ids: mode.hashed?.p_key_ids ?? null,
      };
    }
    // Security: a failed SMS handoff must never retry through the older signature.
    const { data, error } = await admin.rpc("begin_appointment_reminder_handoff", {
      p_appointment_id: claim.appointmentId,
      p_channel: claim.channel,
      p_kind: claim.kind,
      p_generation: claim.generation,
      p_claim_token: claim.claimToken,
      p_starts_at: claim.startsAtIso,
      p_studio_id: target.studioId,
      p_client_id: target.clientId,
      p_destination_digest: digest(target.destination),
      p_timezone: target.timezone,
      p_intake_only: target.intakeOnly,
      ...evidence,
    });
    if (error || typeof data !== "boolean") return "unavailable";
    return data ? "current" : "superseded";
  } catch {
    return "unavailable";
  }
}

export async function recordAppointmentReminder(
  admin: SupabaseClient,
  claim: HeldReminderClaim,
  success: boolean,
  handoff?: { uncertain: boolean },
): Promise<void> {
  try {
    const { data, error } = await admin.rpc("record_appointment_reminder_v2", {
      p_appointment_id: claim.appointmentId,
      p_channel: claim.channel,
      p_kind: claim.kind,
      p_generation: claim.generation,
      p_claim_token: claim.claimToken,
      p_starts_at: claim.startsAtIso,
      p_success: success,
      ...(handoff ? { p_handoff: true, p_uncertain: handoff.uncertain } : {}),
    });
    if (!error && (data === "recorded" || data === "stale")) return;
  } catch {
    // Constraint: a lost receipt leaves the pending key closed to a second provider call.
  }
  diagnostic("record_appointment_reminder_failed", claim.channel, claim.kind);
}
