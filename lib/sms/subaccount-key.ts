import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { syntheticKey } from "./kappa-simulation";
import { readSubaccountKey } from "./provider/twilio-subaccounts";
import { ACCOUNT_SID } from "./provider/types";
import { rpcAcrossStackSignatures } from "./stack-objects";

export type SubaccountState = "active" | "suspended" | "closed";
export type SubaccountKey =
  | { ok: true; authToken: string; studioId: string | null; state: SubaccountState }
  | { ok: false; reason: "unknown" | "stopped" | "unavailable" | "asked_too_soon" };

const STATES: readonly SubaccountState[] = ["active", "suspended", "closed"];
export const KEY_LIFETIME_MS = 10 * 60_000;
export const REREAD_GAP_MS = 60_000;
export const FAILED_READ_GAP_MS = 5_000;
const UNKNOWN_LIMIT = 200;

type Held = { authToken: string; readAt: number };
type Asked = { authToken: string } | "unavailable" | "asked_too_soon";
const held = new Map<string, Held>();
const askedAt = new Map<string, number>();
const asking = new Map<string, Promise<Asked>>();
const unknown = new Map<string, number>();

export function forgetSubaccountKey(accountSid: string): void {
  held.delete(accountSid);
}

export function forgetAllSubaccountKeys(): void {
  for (const map of [held, askedAt, asking, unknown]) map.clear();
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

async function readFromTwilio(accountSid: string): Promise<Asked> {
  const synthetic = syntheticKey(accountSid);
  if (synthetic) return { authToken: synthetic };
  const read = await readSubaccountKey(accountSid);
  if (read.ok) return { authToken: read.authToken };
  logRead(read.code);
  return "unavailable";
}

async function ask(accountSid: string, gap: number, now: number): Promise<Asked> {
  const running = asking.get(accountSid);
  if (running) return running;
  if (now - (askedAt.get(accountSid) ?? -Infinity) < gap) return "asked_too_soon";
  askedAt.set(accountSid, now);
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
  options: { reread?: boolean; evenIfSuspended?: boolean; admin?: SupabaseClient; now?: number } = {},
): Promise<SubaccountKey> {
  const now = options.now ?? Date.now();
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
  if (known.state === "closed" || (known.state === "suspended" && !options.evenIfSuspended)) return { ok: false, reason: "stopped" };
  const have = held.get(accountSid);
  if (have && !options.reread && now - have.readAt < KEY_LIFETIME_MS) return { ok: true, authToken: have.authToken, ...known };
  const asked = await ask(accountSid, options.reread ? REREAD_GAP_MS : FAILED_READ_GAP_MS, now);
  if (typeof asked === "string") return { ok: false, reason: asked };
  if (known.state === "active") held.set(accountSid, { authToken: asked.authToken, readAt: now });
  return { ok: true, authToken: asked.authToken, ...known };
}
