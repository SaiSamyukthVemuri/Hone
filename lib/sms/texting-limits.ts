import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { smsParts } from "./gsm7";
import { rpcAcrossStackSignatures, type StackRpcResult } from "./stack-objects";
import type { TextingLimit } from "./texting-limit";
import { resolveStudioSmsSender, type StudioSenderResolution } from "./studio-sender";
import type { TwilioAccount } from "./twilio-account";

export type LimitAnswer = { state: "open" } | { state: "closed" } | { state: "stopped"; limit: TextingLimit } | { state: "unreadable" };

const DECISIONS: Readonly<Record<string, LimitAnswer>> = {
  open: { state: "open" },
  studio_day: { state: "stopped", limit: "day" },
  studio_month: { state: "stopped", limit: "month" },
  all_month: { state: "stopped", limit: "month" },
  // Security: a client's text that nobody could check may be a STOP, so nothing is sent until it was read.
  unchecked_texts: { state: "unreadable" },
  // Constraint: the rule of 0663 ended between finding the number and sending, such as a pause.
  not_on: { state: "closed" },
};

type Notice = { severity: "warning" | "critical"; event: string; message: string; every: "studio_day" | "studio_month" | "all_month" };
const NOTICES: Readonly<Record<string, Notice>> = {
  studio_day_alert: { severity: "warning", event: "texting_limit_near", every: "studio_day", message: "A studio has sent most of the texts it may send in one day." },
  studio_day_stop: { severity: "critical", event: "texting_limit_stopped", every: "studio_day", message: "A studio reached its limit of texts for one day. Its texts start again at midnight GMT; emails go on." },
  studio_month_alert: { severity: "warning", event: "texting_limit_near", every: "studio_month", message: "A studio's texting cost this month passed the first limit. At the second one its texts stop." },
  studio_month_stop: { severity: "critical", event: "texting_limit_stopped", every: "studio_month", message: "A studio's texting cost reached its limit for this month, so its texts stopped; emails go on. The limit can be raised (sms-account-suspension runbook, section 12)." },
  all_month_alert: { severity: "warning", event: "texting_limit_near", every: "all_month", message: "The texting cost of all new studios together passed the first limit for this month. At the second one their texts stop." },
  unchecked_texts: { severity: "warning", event: "texts_held_unchecked", every: "studio_day", message: "A studio's texts are held back while a client's text to it is checked, because it may be a STOP; emails go on. This normally ends within five minutes. If it lasts, see whether the job /api/cron/sms-inbound-recovery runs (sms-account-suspension runbook, section 11)." },
  all_month_stop: { severity: "critical", event: "texting_limit_stopped", every: "all_month", message: "The texting cost of all new studios together reached the limit for this month, so their texts stopped; emails go on. The limit can be raised (sms-account-suspension runbook, section 12)." },
};

const told = new Set<string>();
const TOLD_LIMIT = 2_000;

// Security: told once per day or month; a studio's members must not read Hone's cost, so it is a detail only.
async function tell(counted: string, studioId: string | null, reached: readonly string[]): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  for (const name of reached) {
    const notice = NOTICES[name];
    if (!notice) continue;
    const { every, ...alert } = notice;
    const key = `${every === "all_month" ? "all" : counted}:${every === "studio_day" ? day : day.slice(0, 7)}:${name}`;
    if (told.has(key)) continue;
    if (told.size >= TOLD_LIMIT) told.clear();
    told.add(key);
    try {
      await recordOpsAlert({ ...alert, studioId: null, route: "lib/sms/texting-limits", safeDetails: { limit: name, studio: every === "all_month" ? null : studioId }, dedupeKey: key });
    } catch {
      told.delete(key);
    }
  }
}

async function understood(counted: string, read: StackRpcResult): Promise<LimitAnswer> {
  const row = read.ok && Array.isArray(read.data) ? (read.data[0] as { decision?: unknown; studio_id?: unknown; reached?: unknown } | undefined) : undefined;
  // Security: an answer that is not understood sends nothing.
  const answer = typeof row?.decision === "string" && Object.hasOwn(DECISIONS, row.decision) ? DECISIONS[row.decision]! : null;
  if (!row || !answer) {
    console.error(JSON.stringify({ event: "texting_limit_not_read", timestamp: new Date().toISOString() }));
    return { state: "unreadable" };
  }
  const held = row.decision === "unchecked_texts" ? ["unchecked_texts"] : [];
  const reached = held.concat(Array.isArray(row.reached) ? row.reached.filter((r): r is string => typeof r === "string") : []);
  await tell(counted, typeof row.studio_id === "string" ? row.studio_id : null, reached);
  return answer;
}

// Constraint: the studio on Hone's list has no limit here, so nothing is asked for it.
export async function reserveText(account: TwilioAccount, body: string): Promise<LimitAnswer> {
  const parts = smsParts(body);
  if (account.owner === "legacy") {
    const { countedStudio } = account;
    if (!countedStudio) return { state: "open" };
    return understood(countedStudio, await rpcAcrossStackSignatures(createAdminClient(), "reserve_shared_texts", [{ p_studio_id: countedStudio, p_parts: parts }]));
  }
  const admin = createAdminClient();
  return understood(account.accountSid, await rpcAcrossStackSignatures(admin, "reserve_studio_texts", [{ p_account_sid: account.accountSid, p_parts: parts }]));
}

export type SenderNow = StudioSenderResolution | { ok: false; reason: "no_active_sender"; sendingClosed: true; limit: TextingLimit };

async function limitNow(admin: SupabaseClient, account: TwilioAccount): Promise<LimitAnswer> {
  if (account.owner === "hone") {
    return understood(account.accountSid, await rpcAcrossStackSignatures(admin, "texting_limit_state", [{ p_account_sid: account.accountSid, p_parts: 1 }]));
  }
  const { countedStudio } = account;
  if (!countedStudio) return { state: "open" };
  return understood(countedStudio, await rpcAcrossStackSignatures(admin, "shared_texting_limit_state", [{ p_studio_id: countedStudio, p_parts: 1 }]));
}

// Constraint: only for sending and for the owner's page; what a client agreed to never depends on a limit.
export async function resolveSenderWithinLimits(admin: SupabaseClient, studioId: string): Promise<SenderNow> {
  const sender = await resolveStudioSmsSender(admin, studioId);
  if (!sender.ok) return sender;
  const answer = await limitNow(admin, sender.account);
  if (answer.state === "open") return sender;
  if (answer.state === "closed") return { ok: false, reason: "no_active_sender" };
  return answer.state === "stopped" ? { ok: false, reason: "no_active_sender", sendingClosed: true, limit: answer.limit } : { ok: false, reason: "read_failed" };
}
