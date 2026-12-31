import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { readCarrierAnswer, writeCarrierAnswer } from "./carrier-answer";
import { notifySendingOpened, notifyTextingReady, notifyVerificationNews } from "./texting-ready-notice";
import { isRefused, verificationChange, type HoneTask, type RecordedVerification, type RegistrationStatus } from "./toll-free-decision";
import { tollFreeFormConfigured } from "./toll-free-verification";
import { checkSenderAccount, senderAccountFor } from "./sender-account";
import { readUsTextingEntitlement } from "./us-texting-entitlement";
import { fundedUsStudio } from "./us-texting-access";
import { honeRegistrationOpen, sendingOpen, type TwilioAccount } from "./twilio-account";
import { numberInScope } from "./studio-allowlist";
import { PROVIDER_REQUEST_TIMEOUT_MS, TOLL_FREE_E164, type CampaignReading, type CampaignStatusReader } from "./provider/types";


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

export type CampaignSyncOutcome =
  | { result: "recorded"; status: BindingStatus | RegistrationStatus; activated?: true }
  | { result: "refused"; reason: string }
  | { result: "skipped"; reason: "no_active_sender" | "no_verification" | "number_not_owned" | "unknown_status" | "account_closed" }
  | { result: "failed"; reason: "state_read_failed" | "provider_read_failed" | "write_failed" | "activation_failed" };

type LiveSender = { id: string; status: string; phone_number: string | null; messaging_service_sid: string | null };
type LiveBinding = { sender_id: string; phone_number?: string; checked_at: string | null; campaign_status?: string };
type LiveRegistration = RecordedVerification & { sender_id: string; phone_number: string; kind: string; updated_at: string | null };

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

// Constraint: the owner is told "Hone has been told" only on states that raise this alert.
export async function tellHone(studioId: string, { why, codes }: HoneTask): Promise<void> {
  await recordOpsAlert({
    severity: "critical",
    event: "sms_number_needs_hone",
    message: "A studio's texting number needs a person at Hone. The owner has been told that Hone is looking into it.",
    studioId,
    safeDetails: { why, codes: codes.join(", ") },
  });
}

export async function syncStudioCampaignBinding(args: {
  admin: SupabaseClient;
  provider: CampaignStatusReader;
  account: TwilioAccount;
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
  if (!sender || (sender.status !== "active" && !(sender.status === "awaiting_verification" && TOLL_FREE_E164.test(sender.phone_number ?? "")))) {
    return { result: "skipped", reason: "no_active_sender" };
  }
  if (!sender.phone_number || !NANP.test(sender.phone_number) || !sender.messaging_service_sid || !MESSAGING_SERVICE_SID.test(sender.messaging_service_sid)) {
    await alert(studioId, "sender_shape", null);
    return { result: "failed", reason: "state_read_failed" };
  }
  // Security: a number of another account is never looked up in this one, or it would read as "not owned".
  const stored = await checkSenderAccount(admin, args.account, { studioId, phoneNumber: sender.phone_number });
  if (stored !== "same") {
    await alert(studioId, "sender_account", stored);
    return { result: "failed", reason: "state_read_failed" };
  }
  const binding = (state.campaign_bindings as LiveBinding[]).find((b) => b.sender_id === sender.id);
  const live = { id: sender.id, phone_number: sender.phone_number, messaging_service_sid: sender.messaging_service_sid };
  if (TOLL_FREE_E164.test(sender.phone_number)) {
    const refresh = binding !== undefined && (args.bindingRefreshFits?.() ?? true);
    const campaign = refresh ? await syncCampaign({ admin, provider, studioId, sender: live, binding }) : null;
    const verification = await syncTollfreeVerification({ admin, provider, studioId, account: args.account, sender: { id: sender.id, phone_number: sender.phone_number, status: sender.status }, registrations: state.registrations });
    const outcome = campaign && campaign.result !== "recorded" ? campaign : verification;
    return binding && !refresh ? { ...outcome, bindingRefreshDeferred: true } : outcome;
  }
  return syncCampaign({ admin, provider, studioId, sender: live, binding });
}

// Constraint: the replaced record names the decision, so each answer is told exactly once.
const decisionOf = (senderId: string, replaced: string | null | undefined) => `${senderId}:${replaced ?? "first"}`;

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
  // Constraint: only the current toll-free decision can announce a toll-free approval.
  if (!TOLL_FREE_E164.test(sender.phone_number) && mapped.status === "verified") {
    if (before !== "verified") {
      const told = await notifyTextingReady({ admin, studioId, approvalId: sender.id });
      if (told === "not_sending_yet") await notifyVerificationNews({ admin, studioId, decisionId: sender.id, news: { kind: "approved_not_sending" } });
    } else {
      await checkHeldNotice(admin, studioId, sender.id);
    }
  }
  const stopped = before === "verified" && mapped.status === "suspended";
  if (!TOLL_FREE_E164.test(sender.phone_number) && ((mapped.status === "failed" && before !== "failed") || stopped)) {
    const decisionId = decisionOf(sender.id, binding?.checked_at);
    await notifyVerificationNews({ admin, studioId, decisionId, news: { kind: "with_hone", stopped: before === "verified" } });
    await tellHone(studioId, { why: "campaign_refused", codes: [] });
  }
  return { result: "recorded", status: mapped.status };
}

type VerifiedSender = { id: string; phone_number: string };
type RecordOutcome = { ok: true } | { ok: false; outcome: CampaignSyncOutcome };

const verificationOf = (registrations: readonly LiveRegistration[], sender: VerifiedSender) =>
  registrations.find((r) => r.sender_id === sender.id && r.phone_number === sender.phone_number && r.kind === "toll_free_verification");

async function recordVerification(
  admin: SupabaseClient,
  studioId: string,
  sender: VerifiedSender,
  next: { status: string; missing: string | null; reference: string | null; replaces: string | null },
): Promise<RecordOutcome> {
  const write = await admin.rpc("record_studio_sms_sender_registration", {
    p_studio_id: studioId,
    p_expected_sender_id: sender.id,
    p_expected_phone: sender.phone_number,
    p_status: next.status,
    p_missing: next.missing,
    p_provider_reference: next.reference,
    p_expected_updated_at: next.replaces,
  });
  const row = Array.isArray(write.data) ? (write.data[0] as { result?: unknown } | undefined) : undefined;
  if (refusedForOrder(write.error)) {
    await alert(studioId, "tollfree_write", LEGACY_STOPS_UNATTRIBUTED);
    return { ok: false, outcome: { result: "refused", reason: LEGACY_STOPS_UNATTRIBUTED } };
  }
  if (write.error || typeof row?.result !== "string") {
    await alert(studioId, "tollfree_write", write.error?.code ?? null);
    return { ok: false, outcome: { result: "failed", reason: "write_failed" } };
  }
  return row.result === "recorded" ? { ok: true } : { ok: false, outcome: { result: "refused", reason: row.result } };
}

async function checkHeldNotice(admin: SupabaseClient, studioId: string, senderId: string) {
  const { readError } = await notifySendingOpened({ admin, studioId, senderId }).catch(() => ({ readError: "notice_read_failed" }));
  if (readError) await alert(studioId, "sending_opened_notice", readError);
}

async function syncTollfreeVerification(args: {
  admin: SupabaseClient;
  account: TwilioAccount;
  provider: CampaignStatusReader;
  studioId: string;
  sender: VerifiedSender & { status: string };
  registrations: unknown;
}): Promise<CampaignSyncOutcome> {
  const { admin, provider, studioId, sender } = args;
  if (!Array.isArray(args.registrations)) {
    await alert(studioId, "tollfree_state_read", null);
    return { result: "failed", reason: "state_read_failed" };
  }
  const existing = verificationOf(args.registrations as LiveRegistration[], sender);
  const replaces = existing?.updated_at ?? null;

  const read = await provider.readTollfreeVerification({ phoneNumber: sender.phone_number });
  if (!read.ok) {
    await alert(studioId, "tollfree_provider_read", read.code);
    return { result: "failed", reason: "provider_read_failed" };
  }
  const formConfigured = tollFreeFormConfigured(process.env);
  const mayNeedCorrection = read.verification.status === "TWILIO_REJECTED" || read.verification.status === null || read.verification.status === "DRAFT";
  let formOpen = false;
  if (mayNeedCorrection && formConfigured && honeRegistrationOpen()) {
    const gate = args.account.owner === "hone" ? await readUsTextingEntitlement(admin, studioId, "status", null) : "legacy";
    formOpen = gate === "legacy" ? numberInScope(studioId) : fundedUsStudio(gate);
  }
  const change = verificationChange(read.verification, existing, { now: new Date(), formOpen });
  if (change.kind === "none") {
    if (change.skipped === "unknown_status") await alert(studioId, "tollfree_unknown_status", null);
    if (change.skipped === "no_verification" && !formConfigured) await alert(studioId, "tollfree_form_not_configured", null);
    return { result: "skipped", reason: change.skipped };
  }

  const written = await recordVerification(admin, studioId, sender, { ...change, replaces });
  if (!written.ok) return written.outcome;
  const decisionId = decisionOf(sender.id, replaces);
  if (change.news) await notifyVerificationNews({ admin, studioId, decisionId, news: change.news });
  if (change.hone) await tellHone(studioId, change.hone);
  if (change.status !== "approved") return { result: "recorded", status: change.status };

  const waiting = sender.status === "awaiting_verification";
  const firstApproval = existing?.status !== "approved";
  const held = async (uncertain = false) => {
    if (firstApproval) {
      await notifyVerificationNews({ admin, studioId, decisionId, news: { kind: uncertain ? "approved_checking" : "approved_not_sending" } });
    }
    return { result: "recorded", status: "approved" } as const;
  };
  if (waiting) {
    // Security: retain approvals during launch holds so the next sweep can resume without refiling.
    if (args.account.owner === "hone") {
      const gate = await readUsTextingEntitlement(admin, studioId, "send", null);
      if (gate !== "legacy" && (!fundedUsStudio(gate) || !sendingOpen(args.account))) {
        if (gate === "unreadable") await alert(studioId, "launch_read", null);
        return held(gate === "unreadable");
      }
    }
    // Constraint: this RPC rechecks the sender and launch permission under lock before applying saved choices.
    const activate = async () => admin.rpc("activate_verified_studio_sms_sender", {
      p_studio_id: studioId,
      p_expected_sender_id: sender.id,
      p_expected_phone: sender.phone_number,
    });
    const activation = await activate().catch(() => null);
    if (!activation?.error && activation?.data === "launch_held") return held();
    if (!activation || activation.error || (activation.data !== "activated" && activation.data !== "already_active")) {
      // Constraint: the write may have succeeded. Record a pending notice until status is confirmed.
      if (!activation || activation.error) await held(true);
      await alert(studioId, "tollfree_activate", activation?.error?.code ?? (typeof activation?.data === "string" ? activation.data : null));
      return { result: "failed", reason: "activation_failed" };
    }
  }
  if (firstApproval) {
    const told = await notifyTextingReady({ admin, studioId, approvalId: decisionId });
    if (told === "not_sending_yet") await held();
  } else {
    await checkHeldNotice(admin, studioId, sender.id);
  }
  return { result: "recorded", status: change.status, ...(waiting ? { activated: true as const } : {}) };
}

// Constraint: after Twilio's HTTP 409 the request is not offered again until Twilio gives a new answer.
export async function closeRequest({ admin, studioId }: { admin: SupabaseClient; studioId: string }): Promise<"closed" | "failed"> {
  const { data, error } = await admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId });
  const state = (data ?? null) as { senders?: unknown; registrations?: unknown } | null;
  if (error || !Array.isArray(state?.senders) || !Array.isArray(state.registrations)) return "failed";
  const [live] = state.senders as LiveSender[];
  if (!live?.phone_number) return "failed";
  const sender = { id: live.id, phone_number: live.phone_number };
  const existing = verificationOf(state.registrations as LiveRegistration[], sender);
  const refused = isRefused(existing) ? existing : null;
  // Constraint: an answer recorded since the last read (approved, in review) is never overwritten.
  if (existing && !refused && !(existing.status === "pending" && existing.provider_reference == null)) return "failed";
  const answer = readCarrierAnswer(refused?.missing_information);
  const written = await recordVerification(admin, studioId, sender, {
    status: refused?.status ?? "rejected",
    missing: writeCarrierAnswer({ ...answer, closed: true }),
    reference: refused?.provider_reference ?? null,
    replaces: existing?.updated_at ?? null,
  });
  if (!written.ok) return "failed";
  await tellHone(studioId, { why: "request_closed", codes: answer.codes });
  return "closed";
}

const SWEEP_MAX_PER_RUN = 200;
export const SWEEP_ROUTE_MAX_DURATION_SECONDS = 120;
// Constraint: Reserve all three requests before the RPC stamps a studio as swept.
export const MAX_PROVIDER_REQUESTS_PER_STUDIO = 3;
export const SWEEP_DATABASE_RESERVE_MS = 10_000;
// Constraint: twice: the last studio, and the one failure of Hone's account whose time is given back.
export const SWEEP_BUDGET_MS =
  SWEEP_ROUTE_MAX_DURATION_SECONDS * 1000 - 2 * MAX_PROVIDER_REQUESTS_PER_STUDIO * PROVIDER_REQUEST_TIMEOUT_MS - SWEEP_DATABASE_RESERVE_MS;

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

async function syncByAccount(
  admin: SupabaseClient,
  studioId: string,
  readerFor: (account: TwilioAccount) => CampaignStatusReader | null,
): Promise<{ account: TwilioAccount | null; out: CampaignSyncOutcome & { bindingRefreshDeferred?: true } }> {
  const owned = await senderAccountFor(admin, { studioId });
  if (!owned.ok) {
    if (owned.reason === "no_sender") return { account: null, out: { result: "skipped", reason: "no_active_sender" } };
    if (owned.reason === "stopped") return { account: null, out: { result: "skipped", reason: "account_closed" } };
    await alert(studioId, "sender_account", owned.reason);
    return { account: null, out: { result: "failed", reason: "state_read_failed" } };
  }
  const { account } = owned;
  const provider = readerFor(account);
  if (!provider) return { account, out: { result: "skipped", reason: "account_closed" } };
  return { account, out: await syncStudioCampaignBinding({ admin, provider, account, studioId }) };
}

export async function syncCampaignBindings(args: {
  admin: SupabaseClient;
  readerFor: (account: TwilioAccount) => CampaignStatusReader | null;
  now?: () => number;
  budgetMs?: number;
  onlyWaiting?: boolean;
}): Promise<CampaignSweepSummary> {
  const now = args.now ?? Date.now;
  const started = now();
  let deadline = started + Math.min(args.budgetMs ?? SWEEP_BUDGET_MS, SWEEP_BUDGET_MS);
  const summary: CampaignSweepSummary = { checked: 0, recorded: 0, refused: 0, skipped: 0, failed: 0, read_failed: false, stopped_early: false, deferred: 0 };
  const seen = new Set<string>();
  let honeDown = false;
  const readerFor = (account: TwilioAccount) => (account.owner === "hone" && honeDown ? null : args.readerFor(account));
  while (summary.checked < SWEEP_MAX_PER_RUN) {
    // Constraint: claim one studio at a time, so a budget cut-off leaves the rest unstamped for the next run.
    if (now() >= deadline) {
      summary.stopped_early = true;
      break;
    }
    const { data, error } = args.onlyWaiting
      ? await args.admin.rpc("studio_sms_waiting_sweep_batch", { p_limit: 1 })
      : await args.admin.rpc("studio_sms_campaign_sweep_batch", { p_limit: 1 });
    if (error || !Array.isArray(data)) {
      summary.read_failed = true;
      break;
    }
    const studioId = (data as Array<{ studio_id: string }>)[0]?.studio_id;
    if (!studioId || seen.has(studioId)) break;
    seen.add(studioId);
    summary.checked += 1;
    const before = now();
    const { account, out } = await syncByAccount(args.admin, studioId, readerFor);
    const waited = now() - before;
    // Constraint: a silent parent account is asked once per run and never uses up the other studios' time.
    if (account?.owner === "hone" && out.result === "failed" && out.reason === "provider_read_failed" && waited >= PROVIDER_REQUEST_TIMEOUT_MS) {
      honeDown = true;
      deadline += waited;
    }
    if (out.bindingRefreshDeferred) summary.deferred += 1;
    if (out.result === "recorded") summary.recorded += 1;
    else if (out.result === "refused") summary.refused += 1;
    else if (out.result === "skipped") summary.skipped += 1;
    else summary.failed += 1;
    // Constraint: 0661 stamps a waiting studio on claim. Leave the untried studios first next time.
    if (args.onlyWaiting && honeDown) {
      summary.stopped_early = true;
      break;
    }
  }
  return summary;
}
