import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { notifyTextingNeedsChanges, notifyTextingReady } from "./texting-ready-notice";
import { PROVIDER_REQUEST_TIMEOUT_MS, type CampaignReading, type CampaignStatusReader, type TollfreeVerificationReading } from "./provider/types";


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

export function mapCampaignStatus(reading: CampaignReading): { ok: true; campaignSid: string | null; status: BindingStatus } | { ok: false } {
  if (reading.campaignSid === null) return { ok: true, campaignSid: null, status: "none" };
  if (!CAMPAIGN_SID.test(reading.campaignSid)) return { ok: false };
  const status = BY_PROVIDER_STATUS[(reading.status ?? "").toUpperCase()] ?? "unrecognized";
  return { ok: true, campaignSid: reading.campaignSid, status };
}

export type RegistrationStatus = "pending" | "requires_information" | "approved" | "rejected" | "suspended";

const TOLL_FREE = /^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$/;
const VERIFICATION_REFERENCE = /^[A-Za-z0-9_-]{1,64}$/;
const REASON_MAX = 300;

// Constraint: the reason the owner sees is carrier codes only; provider text is never stored or shown.
function codesReason(codes: number[]): string {
  if (codes.length === 0) return "Carrier codes: none given";
  let out = "Carrier codes:";
  for (const [i, c] of codes.entries()) {
    const next = `${out}${i === 0 ? " " : ", "}${c}`;
    if (next.length > REASON_MAX) break;
    out = next;
  }
  return out;
}

export function mapTollfreeVerification(
  reading: TollfreeVerificationReading,
): { ok: true; status: RegistrationStatus | null; missing: string | null; reference: string | null; unknown?: true } | { ok: false } {
  if (reading.status === null || reading.status === "DRAFT") return { ok: true, status: null, missing: null, reference: null };
  const reference = reading.verificationSid && VERIFICATION_REFERENCE.test(reading.verificationSid) ? reading.verificationSid : null;
  const codes = reading.errorCodes.filter((c) => Number.isInteger(c) && c > 0);
  switch (reading.status) {
    case "TWILIO_APPROVED":
      return { ok: true, status: "approved", missing: null, reference };
    case "PENDING_REVIEW":
    case "IN_REVIEW":
      return { ok: true, status: "pending", missing: null, reference };
    case "TWILIO_REJECTED":
      return reading.editAllowed
        ? { ok: true, status: "requires_information", missing: codesReason(codes), reference }
        : { ok: true, status: "rejected", missing: codes.length > 0 ? codesReason(codes) : null, reference };
    default:
      return { ok: true, status: null, missing: null, reference: null, unknown: true };
  }
}

export type CampaignSyncOutcome =
  | { result: "recorded"; status: BindingStatus | RegistrationStatus; activated?: true }
  | { result: "refused"; reason: string }
  | { result: "skipped"; reason: "no_active_sender" | "no_verification" | "number_not_owned" | "unknown_status" }
  | { result: "failed"; reason: "state_read_failed" | "provider_read_failed" | "write_failed" | "activation_failed" };

type LiveSender = { id: string; status: string; phone_number: string | null; messaging_service_sid: string | null };
type LiveBinding = { sender_id: string; phone_number?: string; checked_at: string | null; campaign_status?: string };
type LiveRegistration = { sender_id: string; phone_number: string; kind: string; status: string; missing_information?: string | null; updated_at: string | null };

const LEGACY_STOPS_UNATTRIBUTED = "legacy_stops_unattributed";
function refusedForOrder(error: unknown): boolean {
  const e = error as { code?: unknown; hint?: unknown } | null;
  return e?.code === "55000" && e.hint === LEGACY_STOPS_UNATTRIBUTED;
}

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
  bindingRefreshFits?: () => boolean;
}): Promise<CampaignSyncOutcome & { bindingRefreshDeferred?: true }> {
  const { admin, provider, studioId } = args;

  const { data, error } = await admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId });
  const state = (data ?? null) as { senders?: unknown; campaign_bindings?: unknown; registrations?: unknown } | null;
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
  if (!sender || (sender.status !== "active" && !(sender.status === "awaiting_verification" && TOLL_FREE.test(sender.phone_number ?? "")))) {
    return { result: "skipped", reason: "no_active_sender" };
  }
  if (!sender.phone_number || !NANP.test(sender.phone_number) || !sender.messaging_service_sid || !MESSAGING_SERVICE_SID.test(sender.messaging_service_sid)) {
    await alert(studioId, "sender_shape", null);
    return { result: "failed", reason: "state_read_failed" };
  }
  const binding = (state.campaign_bindings as LiveBinding[]).find((b) => b.sender_id === sender.id);
  const live = { id: sender.id, phone_number: sender.phone_number, messaging_service_sid: sender.messaging_service_sid };
  if (TOLL_FREE.test(sender.phone_number)) {
    const refresh = binding !== undefined && (args.bindingRefreshFits?.() ?? true);
    const campaign = refresh ? await syncCampaign({ admin, provider, studioId, sender: live, binding }) : null;
    const verification = await syncTollfreeVerification({ admin, provider, studioId, sender: { id: sender.id, phone_number: sender.phone_number, status: sender.status }, registrations: state.registrations });
    const outcome = campaign && campaign.result !== "recorded" ? campaign : verification;
    return binding && !refresh ? { ...outcome, bindingRefreshDeferred: true } : outcome;
  }
  return syncCampaign({ admin, provider, studioId, sender: live, binding });
}

const REFUSED_STATUSES: ReadonlySet<string> = new Set(["requires_information", "rejected"]);

// Constraint: the record each check replaces names the decision, so one refusal is told once and the next one again.
const refusalId = (senderId: string, replaced: string | null | undefined) => `${senderId}:${replaced ?? "first"}`;

async function syncCampaign(args: {
  admin: SupabaseClient;
  provider: CampaignStatusReader;
  studioId: string;
  sender: { id: string; phone_number: string; messaging_service_sid: string };
  binding: LiveBinding | undefined;
}): Promise<CampaignSyncOutcome> {
  const { admin, provider, studioId, sender, binding } = args;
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
    p_expected_checked_at: binding?.checked_at ?? null,
  });
  const row = Array.isArray(write.data) ? (write.data[0] as { result?: unknown } | undefined) : undefined;
  if (refusedForOrder(write.error)) {
    await alert(studioId, "write", LEGACY_STOPS_UNATTRIBUTED);
    return { result: "refused", reason: LEGACY_STOPS_UNATTRIBUTED };
  }
  if (write.error || typeof row?.result !== "string") {
    await alert(studioId, "write", write.error?.code ?? null);
    return { result: "failed", reason: "write_failed" };
  }
  if (row.result !== "recorded") return { result: "refused", reason: row.result };
  const before = binding?.phone_number === sender.phone_number ? binding.campaign_status : undefined;
  if (mapped.status === "verified" && before !== "verified") await notifyTextingReady({ admin, studioId, approvalId: sender.id });
  if (mapped.status === "failed" && before !== "failed" && !TOLL_FREE.test(sender.phone_number)) {
    await notifyTextingNeedsChanges({ studioId, decisionId: refusalId(sender.id, binding?.checked_at) });
  }
  return { result: "recorded", status: mapped.status };
}

async function syncTollfreeVerification(args: {
  admin: SupabaseClient;
  provider: CampaignStatusReader;
  studioId: string;
  sender: { id: string; phone_number: string; status: string };
  registrations: unknown;
}): Promise<CampaignSyncOutcome> {
  const { admin, provider, studioId, sender } = args;
  if (!Array.isArray(args.registrations)) {
    await alert(studioId, "tollfree_state_read", null);
    return { result: "failed", reason: "state_read_failed" };
  }
  const existing = (args.registrations as LiveRegistration[]).find(
    (r) => r.sender_id === sender.id && r.phone_number === sender.phone_number && r.kind === "toll_free_verification",
  );
  const expectedUpdatedAt = existing?.updated_at ?? null;

  const read = await provider.readTollfreeVerification({ phoneNumber: sender.phone_number });
  const parsed = read.ok ? mapTollfreeVerification(read.verification) : ({ ok: false } as const);
  if (!parsed.ok) {
    await alert(studioId, "tollfree_provider_read", read.ok ? "unparseable" : read.code);
    return { result: "failed", reason: "provider_read_failed" };
  }
  const notOwned = read.ok && !read.verification.numberOwned;
  if (notOwned) await alert(studioId, "tollfree_number_not_owned", null);
  if (parsed.unknown) await alert(studioId, "tollfree_unknown_status", null);
  // Constraint: an approval with no verification behind it (deleted, back to draft, number gone) must stop counting.
  if (parsed.status === null && existing?.status !== "approved") {
    return { result: "skipped", reason: notOwned ? "number_not_owned" : parsed.unknown ? "unknown_status" : "no_verification" };
  }
  const mapped = parsed.status === null ? { status: "pending" as const, missing: null, reference: null } : { ...parsed, status: parsed.status };

  const write = await admin.rpc("record_studio_sms_sender_registration", {
    p_studio_id: studioId,
    p_expected_sender_id: sender.id,
    p_expected_phone: sender.phone_number,
    p_status: mapped.status,
    p_missing: mapped.missing,
    p_provider_reference: mapped.reference,
    p_expected_updated_at: expectedUpdatedAt,
  });
  const row = Array.isArray(write.data) ? (write.data[0] as { result?: unknown } | undefined) : undefined;
  if (refusedForOrder(write.error)) {
    await alert(studioId, "tollfree_write", LEGACY_STOPS_UNATTRIBUTED);
    return { result: "refused", reason: LEGACY_STOPS_UNATTRIBUTED };
  }
  if (write.error || typeof row?.result !== "string") {
    await alert(studioId, "tollfree_write", write.error?.code ?? null);
    return { result: "failed", reason: "write_failed" };
  }
  if (row.result !== "recorded") return { result: "refused", reason: row.result };
  const sameAnswer = existing?.status === mapped.status && (existing.missing_information ?? null) === mapped.missing;
  if (REFUSED_STATUSES.has(mapped.status) && !sameAnswer) await notifyTextingNeedsChanges({ studioId, decisionId: refusalId(sender.id, expectedUpdatedAt) });
  if (mapped.status !== "approved" || sender.status !== "awaiting_verification") {
    if (mapped.status === "approved" && existing?.status !== "approved") await notifyTextingReady({ admin, studioId, approvalId: sender.id });
    return { result: "recorded", status: mapped.status };
  }
  // Constraint: owner decision (12 Dec), texting starts on its own once the toll-free number is approved.
  const activation = await admin.rpc("activate_verified_studio_sms_sender", {
    p_studio_id: studioId,
    p_expected_sender_id: sender.id,
    p_expected_phone: sender.phone_number,
  });
  if (activation.error || (activation.data !== "activated" && activation.data !== "already_active")) {
    await alert(studioId, "tollfree_activate", activation.error?.code ?? (typeof activation.data === "string" ? activation.data : null));
    return { result: "failed", reason: "activation_failed" };
  }
  await notifyTextingReady({ admin, studioId, approvalId: sender.id });
  return { result: "recorded", status: mapped.status, activated: true };
}

const SWEEP_MAX_PER_RUN = 200;
export const SWEEP_ROUTE_MAX_DURATION_SECONDS = 60;
// Constraint: Reserve all three requests before the RPC stamps a studio as swept.
export const MAX_PROVIDER_REQUESTS_PER_STUDIO = 3;
export const SWEEP_DATABASE_RESERVE_MS = 10_000;
export const SWEEP_BUDGET_MS =
  SWEEP_ROUTE_MAX_DURATION_SECONDS * 1000 - MAX_PROVIDER_REQUESTS_PER_STUDIO * PROVIDER_REQUEST_TIMEOUT_MS - SWEEP_DATABASE_RESERVE_MS;

export type CampaignSweepSummary = {
  checked: number;
  recorded: number;
  refused: number;
  skipped: number;
  failed: number;
  read_failed: boolean;
  stopped_early: boolean;
  deferred: number;
};

export async function syncCampaignBindings(args: {
  admin: SupabaseClient;
  provider: CampaignStatusReader;
  now?: () => number;
  budgetMs?: number;
}): Promise<CampaignSweepSummary> {
  const now = args.now ?? Date.now;
  const started = now();
  const deadline = started + Math.min(args.budgetMs ?? SWEEP_BUDGET_MS, SWEEP_BUDGET_MS);
  const summary: CampaignSweepSummary = { checked: 0, recorded: 0, refused: 0, skipped: 0, failed: 0, read_failed: false, stopped_early: false, deferred: 0 };
  const seen = new Set<string>();
  while (summary.checked < SWEEP_MAX_PER_RUN) {
    // Constraint: claim one studio at a time, so a budget cut-off leaves the rest unstamped for the next run.
    if (now() >= deadline) {
      summary.stopped_early = true;
      break;
    }
    const { data, error } = await args.admin.rpc("studio_sms_campaign_sweep_batch", { p_limit: 1 });
    if (error || !Array.isArray(data)) {
      summary.read_failed = true;
      break;
    }
    const studioId = (data as Array<{ studio_id: string }>)[0]?.studio_id;
    if (!studioId || seen.has(studioId)) break;
    seen.add(studioId);
    summary.checked += 1;
    const out = await syncStudioCampaignBinding({ admin: args.admin, provider: args.provider, studioId });
    if (out.bindingRefreshDeferred) summary.deferred += 1;
    if (out.result === "recorded") summary.recorded += 1;
    else if (out.result === "refused") summary.refused += 1;
    else if (out.result === "skipped") summary.skipped += 1;
    else summary.failed += 1;
  }
  return summary;
}
