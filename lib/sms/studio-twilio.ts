import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { campaignStatusReaderFor, fakeSubaccountProvider } from "./provider";
import { twilioSubaccountProvider } from "./provider/twilio-subaccounts";
import type { CampaignStatusReader } from "./provider/types";
import { senderAccountFor } from "./sender-account";
import { ensureStudioSubaccount, type StudioSubaccount } from "./studio-subaccount";
import type { TwilioAccount } from "./twilio-account";

type SetupAccount = { ok: true; account: TwilioAccount } | Extract<StudioSubaccount, { ok: false }>;

// Constraint: a held number keeps its stored account or stops; only a studio without one gets a subaccount.
export async function accountForSetup(input: { admin: SupabaseClient; studioId: string; kind: "live" | "fake"; holdsNumber: boolean }): Promise<SetupAccount> {
  const { admin, studioId, kind } = input;
  if (input.holdsNumber) {
    const owned = await senderAccountFor(admin, { studioId });
    if (owned.ok) return owned;
    if (owned.reason === "unreadable") return { ok: false, reason: "unavailable" };
    if (owned.reason !== "no_sender") return { ok: false, reason: "stopped" };
  }
  return ensureStudioSubaccount({ admin, studioId, provider: kind === "live" ? twilioSubaccountProvider : fakeSubaccountProvider });
}

export async function studioTwilioAccount(admin: SupabaseClient, studioId: string): Promise<TwilioAccount | null> {
  const owned = await senderAccountFor(admin, { studioId });
  return owned.ok ? owned.account : null;
}

export async function studioStatusReader(admin: SupabaseClient, studioId: string): Promise<{ account: TwilioAccount; provider: CampaignStatusReader } | null> {
  const account = await studioTwilioAccount(admin, studioId);
  const provider = account && campaignStatusReaderFor(account);
  return account && provider ? { account, provider } : null;
}
