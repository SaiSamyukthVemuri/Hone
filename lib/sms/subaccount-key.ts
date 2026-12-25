import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { syntheticKey } from "./kappa-simulation";
import { readSubaccountKey } from "./provider/twilio-subaccounts";
import { ACCOUNT_SID } from "./provider/types";
import { rpcAcrossStackSignatures } from "./stack-objects";

export type SubaccountState = "active" | "suspended" | "closed";
export type SubaccountKey =
  | { ok: true; authToken: string; justRead: boolean; studioId: string | null; state: SubaccountState }
  | { ok: false; reason: "unknown" | "stopped" | "unavailable" };

const STATES: readonly SubaccountState[] = ["active", "suspended", "closed"];
export const KEY_LIFETIME_MS = 10 * 60_000;
export const REREAD_GAP_MS = 60_000;
// Constraint: shorter than the wait before a second try, so that try asks again.
export const FAILED_READ_GAP_MS = 500;
const UNKNOWN_LIMIT = 200;

type Held = { authToken: string; readAt: number };
const held = new Map<string, Held>();
const failedAt = new Map<string, number>();
const asking = new Map<string, Promise<string | null>>();
const unknown = new Map<string, number>();

export function forgetSubaccountKey(accountSid: string): void {
  held.delete(accountSid);
}

export function forgetAllSubaccountKeys(): void {
  for (const map of [held, failedAt, asking, unknown]) map.clear();
}

async function knownAccount(admin: SupabaseClient, accountSid: string): Promise<{ studioId: string | null; state: SubaccountState } | "unknown" | "unreadable"> {
  const read = await rpcAcrossStackSignatures(admin, "studio_twilio_account", [{ p_studio_id: null, p_account_sid: accountSid }]);
  if (!read.ok) return read.notApplied ? "unknown" : "unreadable";
  if (!Array.isArray(read.data)) return "unreadable";
  const row = read.data[0] as { studio_id?: unknown; state?: unknown } | undefined;
  if (!row) return "unknown";
  const state = STATES.find((s) => s === row.state);
  return state ? { studioId: typeof row.studio_id === "string" ? row.studio_id : null, state } : "unreadable";
}

// Security: only fixed words are logged, never the account, the key or Twilio's text.
function logRead(outcome: string): void {
  console.error(JSON.stringify({ event: "sms_subaccount_key_not_read", outcome, timestamp: new Date().toISOString() }));
}

async function readFromTwilio(accountSid: string): Promise<string | null> {
  const synthetic = syntheticKey(accountSid);
  if (synthetic) return synthetic;
  const read = await readSubaccountKey(accountSid);
  if (read.ok) {
    failedAt.delete(accountSid);
    return read.authToken;
  }
  failedAt.set(accountSid, Date.now());
  logRead(read.code);
  return null;
}

// Constraint: one question at a time for each account; whoever comes meanwhile gets the same answer.
function ask(accountSid: string): Promise<string | null> {
  const running = asking.get(accountSid);
  if (running) return running;
  const request = readFromTwilio(accountSid).finally(() => asking.delete(accountSid));
  asking.set(accountSid, request);
  return request;
}

function rememberUnknown(accountSid: string, now: number): void {
  if (unknown.size >= UNKNOWN_LIMIT) unknown.clear();
  unknown.set(accountSid, now);
}

// Security: our own table is asked first, so a stopped account loses its key and an unknown one asks nothing.
export async function subaccountKey(
  accountSid: string,
  // Constraint: an incoming text counts in every state of the account, and no earlier failure stands in its way.
  options: { incoming?: boolean; reread?: boolean; admin?: SupabaseClient } = {},
): Promise<SubaccountKey> {
  const now = Date.now();
  if (!ACCOUNT_SID.test(accountSid)) return { ok: false, reason: "unknown" };
  if (now - (unknown.get(accountSid) ?? -Infinity) < REREAD_GAP_MS) return { ok: false, reason: "unknown" };
  const known = await knownAccount(options.admin ?? createAdminClient(), accountSid);
  if (known === "unknown") {
    rememberUnknown(accountSid, now);
    forgetSubaccountKey(accountSid);
    return { ok: false, reason: "unknown" };
  }
  if (known === "unreadable") return { ok: false, reason: "unavailable" };
  if (known.state !== "active") forgetSubaccountKey(accountSid);
  if (known.state !== "active" && !options.incoming) return { ok: false, reason: "stopped" };
  const have = held.get(accountSid);
  if (have && now - have.readAt < (options.reread ? REREAD_GAP_MS : KEY_LIFETIME_MS)) {
    return { ok: true, authToken: have.authToken, justRead: now - have.readAt < REREAD_GAP_MS, ...known };
  }
  if (!options.incoming && now - (failedAt.get(accountSid) ?? -Infinity) < FAILED_READ_GAP_MS) return { ok: false, reason: "unavailable" };
  const authToken = await ask(accountSid);
  if (authToken === null) return { ok: false, reason: "unavailable" };
  if (known.state === "active") held.set(accountSid, { authToken, readAt: Date.now() });
  return { ok: true, authToken, justRead: true, ...known };
}
