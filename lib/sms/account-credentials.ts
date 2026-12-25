import "server-only";
import { subaccountKey } from "./subaccount-key";
import { honeRegistrationOpen, legacyCredentials, sendingOpen, type TwilioAccount, type TwilioCredentials } from "./twilio-account";

// Security: a studio's stored account gives its own key or none; no other account ever stands in for it.
export async function accountCredentials(account: TwilioAccount): Promise<TwilioCredentials | null> {
  if (account.owner === "legacy") return legacyCredentials();
  const key = await subaccountKey(account.accountSid);
  return key.ok ? { accountSid: account.accountSid, authToken: key.authToken } : null;
}

export async function sendingCredentials(account: TwilioAccount): Promise<TwilioCredentials | null> {
  return sendingOpen(account) ? accountCredentials(account) : null;
}

// Constraint: Hone buys and registers in its commercial account only.
export async function registrationCredentials(account: TwilioAccount): Promise<TwilioCredentials | null> {
  return account.owner === "hone" && honeRegistrationOpen() ? accountCredentials(account) : null;
}
