import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOpsAlert } from "@/lib/ops/alerts";
import type { CampaignReading, CampaignStatusReader } from "./provider/types";

// HON-93 slice 3: the ONLY caller of 0229's record_studio_sms_campaign_binding.
//
// For one studio: read its live sender (get_live_studio_sms_sender_registration_state), ask the provider for that Messaging Service's
// A2P campaign, map the provider's status to 0229's vocabulary, and record it with context 'evidence' and the checked_at this run read.
// 0229 refuses the write (binding_changed) when another check landed in between, so a stale run never overwrites a newer answer.
//
// What it never does:
//   - write after a failed read. A state read, provider read or unparseable answer writes NOTHING and raises an ops alert, so an error
//     can never record `verified` (and never erases a verified one either; the next successful check decides).
//   - map anything but the provider's VERIFIED to `verified`.
//   - guess between two live senders.
// A downgrade (suspended, failed, ...) is recorded like any other status, and 0423 then resolves no approved sender: sends stop with no
// code here. Live provider calls happen only where the caller passes the live provider (HONE_SMS_PROVISIONING_LIVE, see the cron route).

export const BINDING_STATUSES = ["verified", "pending", "in_progress", "failed", "suspended", "unrecognized", "none"] as const;
export type BindingStatus = (typeof BINDING_STATUSES)[number];

const CAMPAIGN_SID = /^QE[0-9a-fA-F]{32}$/;
const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;
const NANP = /^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/;

const BY_PROVIDER_STATUS: Record<string, BindingStatus> = {
  VERIFIED: "verified",
  PENDING: "pending",
  IN_PROGRESS: "in_progress",
  FAILED: "failed",
  SUSPENDED: "suspended",
};

/** The provider's answer in 0229's terms. `ok: false` means 0229 would not accept it, so nothing is written. */
export function mapCampaignStatus(reading: CampaignReading): { ok: true; campaignSid: string | null; status: BindingStatus } | { ok: false } {
  if (reading.campaignSid === null) return { ok: true, campaignSid: null, status: "none" };
  if (!CAMPAIGN_SID.test(reading.campaignSid)) return { ok: false };
  const status = BY_PROVIDER_STATUS[(reading.status ?? "").toUpperCase()] ?? "unrecognized";
  return { ok: true, campaignSid: reading.campaignSid, status };
}

export type CampaignSyncOutcome =
  | { result: "recorded"; status: BindingStatus }
  | { result: "refused"; reason: string }
  | { result: "skipped"; reason: "no_active_sender" }
  | { result: "failed"; reason: "state_read_failed" | "provider_read_failed" | "write_failed" };

type LiveSender = { id: string; status: string; phone_number: string | null; messaging_service_sid: string | null };
type LiveBinding = { sender_id: string; checked_at: string | null };

async function alert(studioId: string, stage: string, code: string | null) {
  await recordOpsAlert({
    severity: "warning",
    event: "sms_campaign_binding_check_failed",
    message: "The carrier-approval check for a studio's sending number could not complete; nothing was recorded.",
    studioId,
    safeDetails: { stage, code },
  });
}

export async function syncStudioCampaignBinding(args: {
  admin: SupabaseClient;
  provider: CampaignStatusReader;
  studioId: string;
}): Promise<CampaignSyncOutcome> {
  const { admin, provider, studioId } = args;

  const { data, error } = await admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId });
  const state = (data ?? null) as { senders?: unknown; campaign_bindings?: unknown } | null;
  if (error || !state || !Array.isArray(state.senders) || !Array.isArray(state.campaign_bindings)) {
    await alert(studioId, "state_read", error?.code ?? null);
    return { result: "failed", reason: "state_read_failed" };
  }
  const senders = state.senders as LiveSender[];
  if (senders.length > 1) {
    await alert(studioId, "two_live_senders", null);
    return { result: "failed", reason: "state_read_failed" };
  }
  const sender = senders[0];
  if (!sender || sender.status !== "active") return { result: "skipped", reason: "no_active_sender" };
  if (!sender.phone_number || !NANP.test(sender.phone_number) || !sender.messaging_service_sid || !MESSAGING_SERVICE_SID.test(sender.messaging_service_sid)) {
    await alert(studioId, "sender_shape", null);
    return { result: "failed", reason: "state_read_failed" };
  }
  const expectedCheckedAt = (state.campaign_bindings as LiveBinding[]).find((b) => b.sender_id === sender.id)?.checked_at ?? null;

  const read = await provider.readCampaignStatus({ messagingServiceSid: sender.messaging_service_sid });
  const mapped = read.ok ? mapCampaignStatus(read.campaign) : ({ ok: false } as const);
  if (!mapped.ok) {
    await alert(studioId, "provider_read", read.ok ? "unparseable" : read.code);
    return { result: "failed", reason: "provider_read_failed" };
  }

  const write = await admin.rpc("record_studio_sms_campaign_binding", {
    p_studio_id: studioId,
    p_expected_sender_id: sender.id,
    p_expected_phone: sender.phone_number,
    p_messaging_service_sid: sender.messaging_service_sid,
    p_campaign_sid: mapped.campaignSid,
    p_campaign_status: mapped.status,
    p_context: "evidence",
    p_expected_checked_at: expectedCheckedAt,
  });
  const row = Array.isArray(write.data) ? (write.data[0] as { result?: unknown } | undefined) : undefined;
  if (write.error || typeof row?.result !== "string") {
    await alert(studioId, "write", write.error?.code ?? null);
    return { result: "failed", reason: "write_failed" };
  }
  if (row.result !== "recorded") return { result: "refused", reason: row.result };
  return { result: "recorded", status: mapped.status };
}

/** Bounded per run; the next run takes the least recently attempted, so every sender is reached. */
const SWEEP_LIMIT = 200;

export type CampaignSweepSummary = { checked: number; recorded: number; refused: number; skipped: number; failed: number; read_failed: boolean };

/** Check every studio with an active sender, one at a time. Counts only; no studio ids or numbers in the result. */
export async function syncCampaignBindings(args: {
  admin: SupabaseClient;
  provider: CampaignStatusReader;
}): Promise<CampaignSweepSummary> {
  const summary: CampaignSweepSummary = { checked: 0, recorded: 0, refused: 0, skipped: 0, failed: 0, read_failed: false };
  // 0429's definer: 0191 revoked studio_sms_senders from service_role. Least recently ATTEMPTED first, and it stamps each attempt, so a
  // studio whose check keeps failing rotates too and successive runs reach every sender.
  const { data, error } = await args.admin.rpc("studio_sms_campaign_sweep_batch", { p_limit: SWEEP_LIMIT });
  if (error || !Array.isArray(data)) return { ...summary, read_failed: true };
  for (const { studio_id } of data as Array<{ studio_id: string }>) {
    summary.checked += 1;
    const out = await syncStudioCampaignBinding({ admin: args.admin, provider: args.provider, studioId: studio_id });
    if (out.result === "recorded") summary.recorded += 1;
    else if (out.result === "refused") summary.refused += 1;
    else if (out.result === "skipped") summary.skipped += 1;
    else summary.failed += 1;
  }
  return summary;
}
