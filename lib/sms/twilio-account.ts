import "server-only";
import { onSyntheticKappa, SYNTHETIC_LEGACY_SID, syntheticKey } from "./kappa-simulation";
import { ACCOUNT_SID, AUTH_TOKEN, PROFILE_SID } from "./provider/types";

// Constraint: legacy is the account in use before 0650; a hone account is one studio's own subaccount.
// countedStudio: a studio the shared number serves by the rule in 0663; its texts are counted and limited.
export type TwilioAccount = { readonly owner: "legacy"; readonly countedStudio?: string } | { readonly owner: "hone"; readonly accountSid: string };
export type TwilioCredentials = { accountSid: string; authToken: string };
type Env = Readonly<Record<string, string | undefined>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const LEGACY_ACCOUNT: TwilioAccount = { owner: "legacy" };

export const sameAccount = (a: TwilioAccount, b: TwilioAccount): boolean =>
  a.owner === "hone" ? b.owner === "hone" && a.accountSid === b.accountSid : b.owner === "legacy";

export const legacyAccountSid = (env: Env = process.env): string | null => onSyntheticKappa() ? SYNTHETIC_LEGACY_SID.toLowerCase() : env.TWILIO_ACCOUNT_SID?.trim().toLowerCase() || null;

export function legacyCredentials(env: Env = process.env): TwilioCredentials | null {
  const { TWILIO_ACCOUNT_SID: accountSid, TWILIO_AUTH_TOKEN: authToken } = env;
  return accountSid && authToken ? { accountSid, authToken } : null;
}

// Constraint: a request from the older account is checked with this token alone, as before.
export const legacyAuthToken = (env: Env = process.env): string | null => syntheticKey(SYNTHETIC_LEGACY_SID) ?? (env.TWILIO_AUTH_TOKEN || null);

export type HoneAccountProblem = "not_set" | "malformed" | "same_as_legacy";

export function honeAccountProblem(env: Env = process.env): HoneAccountProblem | null {
  const sid = env.TWILIO_HONE_ACCOUNT_SID ?? "";
  const token = env.TWILIO_HONE_AUTH_TOKEN ?? "";
  if (!sid && !token) return "not_set";
  if (!ACCOUNT_SID.test(sid) || !AUTH_TOKEN.test(token)) return "malformed";
  return sid.toLowerCase() === legacyAccountSid(env) ? "same_as_legacy" : null;
}

// Security: the parent's key makes subaccounts and reads their keys; it never buys, texts or reads for a studio.
export function honeParentCredentials(env: Env = process.env): TwilioCredentials | null {
  if (honeAccountProblem(env) !== null) return null;
  return { accountSid: env.TWILIO_HONE_ACCOUNT_SID!, authToken: env.TWILIO_HONE_AUTH_TOKEN! };
}

// Security: credentials alone open nothing; buying and filing have one switch, texting another.
export const honeRegistrationOpen = (env: Env = process.env): boolean =>
  env.TWILIO_HONE_REGISTRATION_ENABLED === "true" && honeParentCredentials(env) !== null;

export const sendingOpen = (account: TwilioAccount, env: Env = process.env): boolean =>
  account.owner === "legacy" ? legacyCredentials(env) !== null : env.TWILIO_HONE_SENDING_ENABLED === "true" && honeParentCredentials(env) !== null;

// Constraint: Twilio's answers are still read while registration and texting are switched off.
export const statusReadsOpen = (account: TwilioAccount, env: Env = process.env): boolean =>
  (account.owner === "legacy" ? legacyCredentials(env) : honeParentCredentials(env)) !== null;

export const isSharedNumber = (e164: string, env: Env = process.env): boolean => e164 === env.TWILIO_FROM_NUMBER;

// Security: made-up settings for the simulated provider alone; they never reach Twilio's form.
export const SYNTHETIC_FORM_ENV: Env = {
  TWILIO_HONE_NOTIFICATION_EMAIL: "verification@example.test",
  TWILIO_HONE_PRIMARY_PROFILE_SID: `BU${"0".repeat(32)}`,
};

export function honePrimaryProfileSid(env: Env = process.env): string | null {
  const sid = env.TWILIO_HONE_PRIMARY_PROFILE_SID?.trim() ?? "";
  return PROFILE_SID.test(sid) ? sid : null;
}

export function honeNotificationEmail(env: Env = process.env): string | null {
  const email = env.TWILIO_HONE_NOTIFICATION_EMAIL?.trim() ?? "";
  return EMAIL.test(email) ? email : null;
}

let alertedSameAccount = false;
export async function alertIfSameAccount(env: Env = process.env): Promise<void> {
  if (alertedSameAccount || honeAccountProblem(env) !== "same_as_legacy") return;
  alertedSameAccount = true;
  console.error(JSON.stringify({ event: "sms_hone_account_same_as_legacy", timestamp: new Date().toISOString() }));
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "critical",
      event: "sms_hone_account_same_as_legacy",
      message: "TWILIO_HONE_ACCOUNT_SID names the account that was in use before, so texting for new studios stays closed. Set it to Hone's commercial account.",
      route: "lib/sms/twilio-account",
      safeDetails: {},
    });
  } catch {
  }
}