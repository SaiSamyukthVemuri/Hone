import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { campaignStatusReaderFor, fakeSubaccountProvider } from "./provider";
import { twilioSubaccountProvider } from "./provider/twilio-subaccounts";
import type { CampaignStatusReader } from "./provider/types";
import { ACCOUNT_SID } from "./provider/types";
import { matchesUsSetup, type UsSetupAccess } from "./us-texting-access";
import { planForNewNumber } from "./number-plan";
import { senderAccountFor } from "./sender-account";
import { ensureStudioSubaccount, type StudioSubaccount } from "./studio-subaccount";
import type { TwilioAccount } from "./twilio-account";

type SetupAccount = { ok: true; account: TwilioAccount } | Extract<StudioSubaccount, { ok: false }> | { ok: false; reason: "no_paid_plan" | "plan_unreadable" };

// Constraint: a held number keeps its stored account or stops; only a studio without one gets a subaccount.
export async function accountForSetup(input: {
  admin: SupabaseClient;
  studioId: string;
  kind: "live" | "fake";
  holdsNumber: boolean;
  managed?: { access: UsSetupAccess; ownerUserId: string; search: boolean; authorize: () => Promise<boolean> };
}): Promise<SetupAccount> {
  const { admin, studioId, kind, managed } = input;
  if (managed && !matchesUsSetup(managed.access, studioId, managed.ownerUserId)) return { ok: false, reason: "unavailable" };
  if (input.holdsNumber) {
    const owned = await senderAccountFor(admin, { studioId });
    if (owned.ok) return managed && owned.account.owner !== "hone" ? { ok: false, reason: "stopped" } : owned;
    if (managed && owned.reason === "no_sender") return { ok: false, reason: "unavailable" };
    if (owned.reason === "unreadable") return { ok: false, reason: "unavailable" };
    if (owned.reason !== "no_sender") return { ok: false, reason: "stopped" };
  }
  // Constraint: asked before Twilio, so a studio without a paid plan gets no account and starts no purchase.
  if (managed && !managed.search) {
    // Security: only an explicit search can create a subaccount. Selection and retries must reuse one.
    const { data, error } = await admin.rpc("studio_twilio_account", { p_studio_id: studioId, p_account_sid: null });
    const row = !error && Array.isArray(data) && data.length === 1 ? data[0] : null;
    if (row?.studio_id !== studioId || row.state !== "active" || typeof row.account_sid !== "string" || !ACCOUNT_SID.test(row.account_sid)) {
      return { ok: false, reason: "unavailable" };
    }
    return { ok: true, account: { owner: "hone", accountSid: row.account_sid } };
  }
  const plan = managed ? await managed.access.recheck("setup") : await planForNewNumber(admin, studioId);
  if (plan !== "ok") return { ok: false, reason: plan === "no_plan" ? "no_paid_plan" : "plan_unreadable" };
  return ensureStudioSubaccount({ admin, studioId, ...(managed ? { authorize: managed.authorize } : {}), provider: kind === "live" ? twilioSubaccountProvider : fakeSubaccountProvider });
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
