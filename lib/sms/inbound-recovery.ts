import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordSmsKeyword } from "./consent-ledger-store";
import { normalizePhoneForSms } from "./phone";
import { listInboundTexts, type InboundText } from "./provider/twilio-subaccounts";
import { rpcAcrossStackSignatures } from "./stack-objects";
import { subaccountKey } from "./subaccount-key";
import { webhookNumberOwner } from "./webhook-account";
import { isStartKeyword, isStopKeyword, twilioFormSignature } from "./twilio";

const ROUTE = "/api/cron/sms-inbound-recovery";
const INBOUND_PATH = "/api/twilio/inbound-sms";
const MOST_ACCOUNTS = 100;
// Constraint: a text this young may still be on its way by itself; the next round looks again.
const TOO_YOUNG_MS = 60_000;

// Security: only fixed words and counts are logged, never a number, a text, an account or a key.
function logRecovery(event: string, fields: Record<string, number> = {}): void {
  console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

// Security: an unchecked text is never obeyed; it only makes Hone read that account's own list at Twilio.
export async function noteUncheckedInbound(accountSid: string): Promise<boolean> {
  try {
    const noted = await rpcAcrossStackSignatures(createAdminClient(), "note_unchecked_twilio_inbound", [{ p_account_sid: accountSid.trim() }]);
    if (noted.ok && noted.data === true) return true;
  } catch {
    logRecovery("sms_inbound_unchecked_not_noted");
    return false;
  }
  logRecovery("sms_inbound_unchecked_not_noted");
  return false;
}

type Due = { accountSid: string; studioId: string | null; marked: boolean; readFrom: Date; phoneNumbers: string[] };

function dueAccount(raw: unknown): Due | "none" | "unreadable" {
  if (!Array.isArray(raw)) return "unreadable";
  const row = raw[0] as Record<string, unknown> | undefined;
  if (!row) return "none";
  const readFrom = new Date(String(row.read_from));
  if (typeof row.account_sid !== "string" || !Array.isArray(row.phone_numbers) || Number.isNaN(readFrom.getTime())) return "unreadable";
  return {
    accountSid: row.account_sid,
    studioId: typeof row.studio_id === "string" ? row.studio_id : null,
    marked: row.marked === true,
    readFrom,
    phoneNumbers: row.phone_numbers.filter((n): n is string => typeof n === "string"),
  };
}

type Received = InboundText & { to: string };
type Keyword = Received & { stop: boolean; assigned: boolean };

// Constraint: the last word only determines whether to flag a missed restart. Every STOP needs its own receipt.
function lastRestarts(texts: readonly Keyword[]): Set<string> {
  const last = new Map<string, Keyword>();
  for (const text of texts) {
    const key = `${text.from} ${text.to}`;
    const have = last.get(key);
    if (!have || text.sentAt > have.sentAt || (text.sentAt === have.sentAt && text.stop)) last.set(key, text);
  }
  return new Set([...last.values()].filter((text) => !text.stop && text.assigned).map((text) => text.messageSid));
}

type Recovery = { recovered: number; startsLeft: readonly Keyword[]; end: "complete" | "again_soon" | "failed" };
type Deliver = (request: Request) => Promise<Response>;

function signedPost(origin: string, accountSid: string, authToken: string, text: Keyword): Request {
  const url = `${origin}${INBOUND_PATH}`;
  const formParams = { AccountSid: accountSid, MessageSid: text.messageSid, From: text.from, To: text.to, Body: text.body };
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioFormSignature({ authToken, url, formParams }) },
    body: new URLSearchParams(formParams).toString(),
  });
}

async function unrecorded<T extends Received>(admin: SupabaseClient, texts: readonly T[]): Promise<T[] | null> {
  if (texts.length === 0) return [];
  const read = await rpcAcrossStackSignatures(admin, "unrecorded_twilio_messages", [{ p_message_sids: texts.map((t) => t.messageSid) }]);
  if (!read.ok || !Array.isArray(read.data)) return null;
  const ids = new Set(texts.map((t) => t.messageSid));
  if (!read.data.every((id) => typeof id === "string" && ids.has(id))) return null;
  const missing = new Set(read.data);
  return texts.filter((t) => missing.has(t.messageSid));
}

async function recoverableWords(admin: SupabaseClient, due: Due, to: string, list: InboundText[]): Promise<Keyword[] | null> {
  const words: Keyword[] = [];
  for (const text of list) {
    const stop = isStopKeyword(text.body);
    if (!stop && !isStartKeyword(text.body)) continue;
    if (normalizePhoneForSms(text.from) === null) return null;
    words.push({ ...text, to, stop, assigned: false });
  }
  if (!words.some((text) => !text.stop)) return words;
  const owner = await webhookNumberOwner(admin, { owner: "hone", accountSid: due.accountSid }, to, "current");
  if (owner === "unreadable") return null;
  return words.map((text) => ({ ...text, assigned: owner === "same" }));
}


// Security: a recovered STOP is signed and posted like any other, so one receipt counts it once.
async function recoverAccount(admin: SupabaseClient, due: Due, deliver: Deliver, origin: string): Promise<Recovery> {
  const notRead: Recovery = { recovered: 0, startsLeft: [], end: "failed" };
  const key = await subaccountKey(due.accountSid, { incoming: true, reread: true, admin });
  if (!key.ok) return notRead;
  const byId = new Map<string, Keyword>();
  for (const to of due.phoneNumbers) {
    const list = await listInboundTexts({ accountSid: due.accountSid, authToken: key.authToken }, to, due.readFrom);
    if (list === null) return notRead;
    const words = await recoverableWords(admin, due, to, list);
    if (!words) return notRead;
    for (const word of words) {
      const prior = byId.get(word.messageSid);
      if (prior && (prior.to !== to || prior.from !== word.from || prior.body !== word.body || prior.sentAt !== word.sentAt)) return notRead;
      byId.set(word.messageSid, word);
    }
  }
  const texts = [...byId.values()].sort((a, b) => a.sentAt - b.sentAt);
  const missing = await unrecorded(admin, texts);
  if (missing === null) return notRead;
  const old = missing.filter((text) => Date.now() - text.sentAt >= TOO_YOUNG_MS);
  // Security: a START found here is never applied; a STOP may have come in since the list was read.
  const stops = old.filter((text) => text.stop);
  const last = lastRestarts(texts);
  const startsLeft: Keyword[] = [];
  let refused = 0;
  for (const text of old) {
    if (text.stop) continue;
    const receipt = await recordSmsKeyword(admin, { sender: null, phone: text.from, kind: "start", messageSid: text.messageSid });
    if (receipt === "noop") {
      if (last.has(text.messageSid)) startsLeft.push(text);
    } else if (receipt !== "duplicate") {
      refused += 1;
    }
  }
  for (const text of stops) {
    const send = async () => (await deliver(signedPost(origin, due.accountSid, key.authToken, text))).status === 200;
    if (!(await send()) && !(await send())) refused += 1;
  }
  const still = await unrecorded(admin, old);
  const recovered = still === null ? 0 : stops.length - still.filter((text) => text.stop).length;
  if (refused > 0 || still?.length !== 0) return { recovered, startsLeft, end: "failed" };
  return { recovered, startsLeft, end: old.length === missing.length ? "complete" : "again_soon" };
}

async function tell(due: Due, result: Recovery): Promise<void> {
  const about = { studioId: due.studioId, route: ROUTE };
  const starts = result.startsLeft.length;
  if (result.recovered > 0 || starts > 0) {
    await recordOpsAlert({
      ...about,
      severity: "warning",
      event: "sms_inbound_recovered",
      message: "Hone found missed texts to a studio's number. Recovered STOPs stay in effect until a fresh valid START. Recovery never restores permission or sends a reply.",
      safeDetails: { recovered: result.recovered, starts_left: starts },
      // Constraint: concurrent recoveries should only report a missed restart once.
      ...(result.recovered === 0 ? { dedupeKey: `start:${result.startsLeft[starts - 1].messageSid}` } : {}),
    });
  }
  if (result.end === "failed" && due.marked) {
    await recordOpsAlert({
      ...about,
      severity: "critical",
      event: "sms_inbound_not_recovered",
      message: "Texts to a studio's number could not be checked, and Twilio's list of them cannot be read or recorded. A STOP may be waiting, so the studio sends no texts until then; emails go on. Hone tries again every five minutes (sms-account-suspension runbook, section 11).",
      safeDetails: {},
      dedupeKey: `${due.accountSid}:${new Date().toISOString().slice(0, 10)}`,
    });
  }
}

export type RecoveryRun = { ok: boolean; notApplied?: true; accounts: number; recovered: number; startsLeft: number; incomplete: number };

export async function recoverInboundTexts(admin: SupabaseClient, options: { deliver: Deliver; origin: string; budgetMs: number }): Promise<RecoveryRun> {
  const run: RecoveryRun = { ok: true, accounts: 0, recovered: 0, startsLeft: 0, incomplete: 0 };
  const started = Date.now();
  while (run.accounts < MOST_ACCOUNTS && Date.now() - started < options.budgetMs) {
    const readAt = new Date();
    const claimed = await rpcAcrossStackSignatures(admin, "claim_twilio_inbound_check", [undefined]);
    if (!claimed.ok) return claimed.notApplied ? { ...run, notApplied: true } : { ...run, ok: false };
    const due = dueAccount(claimed.data);
    if (due === "none") break;
    if (due === "unreadable") return { ...run, ok: false };
    run.accounts += 1;
    const result = await recoverAccount(admin, due, options.deliver, options.origin);
    run.recovered += result.recovered;
    run.startsLeft += result.startsLeft.length;
    if (result.end === "complete") {
      const finished = await rpcAcrossStackSignatures(admin, "finish_twilio_inbound_check", [{ p_account_sid: due.accountSid, p_through: readAt.toISOString() }]);
      if (!finished.ok) run.ok = false;
    } else if (result.end === "failed") {
      run.incomplete += 1;
      logRecovery("sms_inbound_recovery_incomplete");
    }
    await tell(due, result);
  }
  return run;
}
