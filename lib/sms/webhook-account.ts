import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACCOUNT_SID } from "./provider/types";
import { checkSenderAccount } from "./sender-account";
import { subaccountKey } from "./subaccount-key";
import { validateTwilioFormRequest } from "./twilio";
import { isSharedNumber, LEGACY_ACCOUNT, legacyAccountSid, legacyAuthToken, type TwilioAccount } from "./twilio-account";

type SignedRequest = { signature: string; url: string; formParams: Record<string, string> };
export type WebhookSigner =
  | { ok: true; account: TwilioAccount }
  | { ok: false; status: 403 | 500 | 503; reason: "invalid_signature" | "missing_auth_token" | "account_not_known" | "key_not_read" };

const refuse = (status: 403 | 500 | 503, reason: Extract<WebhookSigner, { ok: false }>["reason"]): WebhookSigner => ({ ok: false, status, reason });

// Security: the posted AccountSid only picks the one key that must match; no second account's key is ever tried.
export async function webhookSigner(request: SignedRequest): Promise<WebhookSigner> {
  const posted = request.formParams.AccountSid?.trim() ?? "";
  const legacySid = legacyAccountSid();
  if (!ACCOUNT_SID.test(posted) || legacySid === null || posted.toLowerCase() === legacySid) {
    const authToken = legacyAuthToken();
    if (!authToken) return refuse(500, "missing_auth_token");
    return validateTwilioFormRequest({ ...request, authToken }) ? { ok: true, account: LEGACY_ACCOUNT } : refuse(403, "invalid_signature");
  }
  const account: TwilioAccount = { owner: "hone", accountSid: posted };
  // Constraint: a STOP counts in every state; Twilio repeats a 503 only by INBOUND_SMS_RETRY_OVERRIDE.
  const key = await subaccountKey(posted, { incoming: true });
  if (!key.ok) return key.reason === "unknown" ? refuse(403, "account_not_known") : refuse(503, "key_not_read");
  if (validateTwilioFormRequest({ ...request, authToken: key.authToken })) return { ok: true, account };
  if (key.justRead) return refuse(403, "invalid_signature");
  // Constraint: a key replaced at Twilio is read once more, at most once a minute for each account.
  const again = await subaccountKey(posted, { incoming: true, reread: true });
  if (!again.ok) return refuse(503, "key_not_read");
  return validateTwilioFormRequest({ ...request, authToken: again.authToken }) ? { ok: true, account } : refuse(403, "invalid_signature");
}

// Security: one account's message never counts for a number that another account owns.
export async function webhookNumberOwner(
  admin: SupabaseClient,
  account: TwilioAccount,
  phoneNumber: string | null,
  assignment: "historical" | "current" = "historical",
): Promise<"same" | "different" | "unassigned" | "unreadable"> {
  if (!phoneNumber) return assignment === "current" ? "unassigned" : "same";
  if (isSharedNumber(phoneNumber)) return account.owner === "legacy" ? "same" : "different";
  const check = await checkSenderAccount(admin, account, { phoneNumber }, assignment);
  if (check === "unreadable" || check === "different" || check === "unassigned") return check;
  if (assignment === "current") {
    if (check === "not_applied") return "unreadable";
    if (check === "no_sender") return account.owner === "legacy" ? "unassigned" : "different";
  }
  // Constraint: the older account may hold numbers Hone never recorded; a studio's subaccount holds none.
  return check === "same" || account.owner === "legacy" ? "same" : "different";
}
