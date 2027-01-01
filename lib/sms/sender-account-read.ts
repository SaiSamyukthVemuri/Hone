import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACCOUNT_SID } from "./provider/types";
import { rpcAcrossStackSignatures } from "./stack-objects";
import { LEGACY_ACCOUNT, type TwilioAccount } from "./twilio-account";

export type SenderKey = { studioId: string; phoneNumber?: string } | { phoneNumber: string };
export type StoredSenderAccount =
  // Constraint: account null means the owner is not known; the country never picks the account.
  | { state: "stored"; studioId: string | null; account: TwilioAccount | null; country: string | null; stopped: boolean }
  | { state: "no_sender" | "not_applied" | "unreadable" };

type Row = { studio_id?: unknown; account_owner?: unknown; account_sid?: unknown; account_country?: unknown; account_state?: unknown };

function accountOf(row: Row): TwilioAccount | null {
  if (row.account_owner === "legacy") return LEGACY_ACCOUNT;
  return row.account_owner === "hone" && typeof row.account_sid === "string" && ACCOUNT_SID.test(row.account_sid) ? { owner: "hone", accountSid: row.account_sid } : null;
}

export async function readStoredSenderAccount(admin: SupabaseClient, key: SenderKey): Promise<StoredSenderAccount> {
  const read = await rpcAcrossStackSignatures(admin, "studio_sms_sender_account", [
    { p_studio_id: "studioId" in key ? key.studioId : null, p_phone_number: key.phoneNumber ?? null },
  ]);
  if (!read.ok) return { state: read.notApplied ? "not_applied" : "unreadable" };
  if (!Array.isArray(read.data) || read.data.length > 1) return { state: "unreadable" };
  const row = read.data[0] as Row | undefined;
  if (!row) return { state: "no_sender" };
  const account = accountOf(row);
  return {
    state: "stored",
    studioId: typeof row.studio_id === "string" ? row.studio_id : null,
    account,
    country: typeof row.account_country === "string" ? row.account_country : null,
    stopped: account?.owner === "hone" && row.account_state !== "active",
  };
}
