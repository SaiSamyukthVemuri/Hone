import "server-only";
import { onSyntheticKappa } from "./kappa-simulation";
import { providerError, type ProviderError } from "./provider/types";
import { subaccountKey } from "./subaccount-key";
import { honeParentCredentials, honeRegistrationOpen, legacyCredentials, sendingOpen, type TwilioAccount, type TwilioCredentials } from "./twilio-account";

// Constraint: "not now" may be tried again; "not configured" may not.
export type AccountCredentials = ({ ok: true } & TwilioCredentials) | { ok: false; reason: "not_configured" | "key_not_read" };

const NOT_CONFIGURED: AccountCredentials = { ok: false, reason: "not_configured" };

export const credentialsError = (refusal: Extract<AccountCredentials, { ok: false }>): ProviderError =>
  refusal.reason === "key_not_read" ? providerError("provider_unavailable", true) : providerError("provider_not_configured", false);

// Security: a studio's stored account gives its own key or none; no other account ever stands in for it.
export async function accountCredentials(account: TwilioAccount): Promise<AccountCredentials> {
  // Security: the test site never asks a real Twilio account, whatever keys it holds.
  if (onSyntheticKappa()) return NOT_CONFIGURED;
  if (account.owner === "legacy") {
    const legacy = legacyCredentials();
    return legacy ? { ok: true, ...legacy } : NOT_CONFIGURED;
  }
  if (!honeParentCredentials()) return NOT_CONFIGURED;
  const key = await subaccountKey(account.accountSid);
  if (key.ok) return { ok: true, accountSid: account.accountSid, authToken: key.authToken };
  return key.reason === "unavailable" ? { ok: false, reason: "key_not_read" } : NOT_CONFIGURED;
}

export async function sendingCredentials(account: TwilioAccount): Promise<AccountCredentials> {
  return sendingOpen(account) ? accountCredentials(account) : NOT_CONFIGURED;
}

// Constraint: Hone buys and registers in its commercial account only.
export async function registrationCredentials(account: TwilioAccount): Promise<AccountCredentials> {
  return account.owner === "hone" && honeRegistrationOpen() ? accountCredentials(account) : NOT_CONFIGURED;
}
