import "server-only";
import { onSyntheticKappa, syntheticWebhookAccounts } from "./kappa-simulation";
import { isSmsDestinationInScope } from "./phone";
import { PROFILE_SID, TOLL_FREE_E164 } from "./provider/types";

export type TwilioAccount = "ca" | "us";
export type TwilioCredentials = { accountSid: string; authToken: string };
type Env = Readonly<Record<string, string | undefined>>;

const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
const AUTH_TOKEN = /^[0-9a-fA-F]{32}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type UsAccountProblem = "not_set" | "malformed" | "same_as_canadian";

export function usAccountProblem(env: Env = process.env): UsAccountProblem | null {
  const sid = env.TWILIO_US_ACCOUNT_SID ?? "";
  const token = env.TWILIO_US_AUTH_TOKEN ?? "";
  if (!sid && !token) return "not_set";
  if (!ACCOUNT_SID.test(sid) || !AUTH_TOKEN.test(token)) return "malformed";
  return sid.toLowerCase() === env.TWILIO_ACCOUNT_SID?.trim().toLowerCase() ? "same_as_canadian" : null;
}

// Security: one account never stands in for the other; a missing or malformed US value closes the US side only.
export function twilioCredentials(account: TwilioAccount, env: Env = process.env): TwilioCredentials | null {
  if (account === "us" && usAccountProblem(env) !== null) return null;
  const accountSid = account === "us" ? env.TWILIO_US_ACCOUNT_SID : env.TWILIO_ACCOUNT_SID;
  const authToken = account === "us" ? env.TWILIO_US_AUTH_TOKEN : env.TWILIO_AUTH_TOKEN;
  return accountSid && authToken ? { accountSid, authToken } : null;
}

export function sendingCredentials(account: TwilioAccount, env: Env = process.env): TwilioCredentials | null {
  if (account === "us" && env.TWILIO_US_SENDING_ENABLED !== "true") return null;
  return twilioCredentials(account, env);
}

export const CANADIAN_OWN_NUMBERS_ENV = "HONE_SMS_CANADIAN_OWN_NUMBERS";

// Security: credentials alone never open buying a number or filing a form; each account has its own switch.
export function registrationCredentials(account: TwilioAccount, env: Env = process.env): TwilioCredentials | null {
  const open = account === "us" ? env.TWILIO_US_REGISTRATION_ENABLED : env[CANADIAN_OWN_NUMBERS_ENV];
  return open === "true" ? twilioCredentials(account, env) : null;
}

export const usRegistrationOpen = (env: Env = process.env): boolean => registrationCredentials("us", env) !== null;

// Constraint: Twilio's answers on US numbers are still read while US registration is switched off.
export function statusReadsOpen(account: TwilioAccount, env: Env = process.env): boolean {
  return (account === "us" ? twilioCredentials("us", env) : registrationCredentials("ca", env)) !== null;
}

export function accountForCountry(country: string | null | undefined): TwilioAccount | null {
  return country === "US" ? "us" : country === "CA" ? "ca" : null;
}

const CANADA = new Set(["CA"] as const);
const UNITED_STATES = new Set(["US"] as const);

export const isSharedNumber = (e164: string, env: Env = process.env): boolean => e164 === env.TWILIO_FROM_NUMBER;

// Constraint: Hone sets up toll-free numbers for US studios only; the shared number is always Canadian.
export function accountForNumber(e164: string, env: Env = process.env): TwilioAccount | null {
  if (isSharedNumber(e164, env)) return "ca";
  if (TOLL_FREE_E164.test(e164) || isSmsDestinationInScope(e164, UNITED_STATES)) return "us";
  return isSmsDestinationInScope(e164, CANADA) ? "ca" : null;
}

// Security: AccountSid only picks which token must match; any account but the US one gets the Canadian token.
export function webhookAccount(postedAccountSid: string | undefined, env: Env = process.env): { account: TwilioAccount; authToken: string | null } {
  const synthetic = syntheticWebhookAccounts();
  if (synthetic) {
    const account = postedAccountSid === synthetic.us.accountSid ? "us" : "ca";
    return { account, authToken: synthetic[account].authToken };
  }
  const us = twilioCredentials("us", env);
  if (us && postedAccountSid === us.accountSid) return { account: "us", authToken: us.authToken };
  return { account: "ca", authToken: env.TWILIO_AUTH_TOKEN || null };
}

// Constraint: without a US account every number is the Canadian account's, exactly as before.
export function numberIsOnOtherAccount(e164: string | null, account: TwilioAccount, env: Env = process.env): boolean {
  if (!e164 || (!twilioCredentials("us", env) && !onSyntheticKappa())) return false;
  const owner = accountForNumber(e164, env);
  return owner !== null && owner !== account;
}

export function usPrimaryProfileSid(env: Env = process.env): string | null {
  const sid = env.TWILIO_US_PRIMARY_PROFILE_SID?.trim() ?? "";
  return PROFILE_SID.test(sid) ? sid : null;
}

export function usNotificationEmail(env: Env = process.env): string | null {
  const email = env.TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL?.trim() ?? "";
  return EMAIL.test(email) ? email : null;
}

let alertedSameAccount = false;
export async function alertIfSameAccount(env: Env = process.env): Promise<void> {
  if (alertedSameAccount || usAccountProblem(env) !== "same_as_canadian") return;
  alertedSameAccount = true;
  console.error(JSON.stringify({ event: "sms_us_account_same_as_canadian", timestamp: new Date().toISOString() }));
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "critical",
      event: "sms_us_account_same_as_canadian",
      message: "TWILIO_US_ACCOUNT_SID names the Canadian account, so US texting stays closed. Set it to the US account.",
      route: "lib/sms/twilio-account",
      safeDetails: {},
    });
  } catch {
  }
}
