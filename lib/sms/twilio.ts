import crypto from "node:crypto";
import { listedMessageKind } from "./inbound-history";
import { isSmsDestinationInScope, isSupportedSmsDestination, normalizePhoneForMatch, normalizePhoneForSms, type SmsDestinationScope } from "./phone";
import { sendingCredentials } from "./account-credentials";
import { isTollFreeNumber } from "./sender-status";
import { forgetSubaccountKey } from "./subaccount-key";
import { TEXTING_LIMIT_REACHED, TEXTING_NOT_ON } from "./texting-limit";
import { reserveText, scopedTextStillPermitted } from "./texting-limits";
import type { AppointmentChangePurpose, AppointmentSmsPurpose } from "./delivery-ledger";
import { LEGACY_ACCOUNT, sendingOpen, type TwilioAccount, type TwilioCredentials } from "./twilio-account";
import {
  FREE_TEXT_CLAUSE_BREAKS,
  FREE_TEXT_STOP_PHRASES,
  SMS_HELP_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  SMS_START_KEYWORDS,
} from "./keywords";



export { normalizePhoneForMatch, normalizePhoneForSms };
export { FREE_TEXT_STOP_PHRASES };


export type SendSmsAttempt = "none" | "refused" | "ambiguous";

export type SendSmsResult =
  | { ok: true; messageSid: string }
  | {
      ok: false;
      error: string;
      retryable: boolean;
      attempt: SendSmsAttempt;
      providerErrorCode?: number;
    };

type SendSmsParams = {
  account: TwilioAccount;
  to: string;
  body: string;
  messagingServiceSid: string | null;
  from: string | null;
  destinations: SmsDestinationScope;
  statusCallbackUrl?: string | null;
  purpose?: AppointmentChangePurpose;
  appointmentPurpose?: AppointmentSmsPurpose;
  beforeDispatch?: () => Promise<boolean>;
};

const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";
const TWILIO_SEND_TIMEOUT_MS = 15_000;
const SENDER_E164 = /^\+[1-9][0-9]{7,14}$/;

const MESSAGE_SID_RE = /^(SM|MM)[0-9a-fA-F]{32}$/;

const PRE_CONNECTION_ERROR_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export function outboundSmsFence(
  env: NodeJS.ProcessEnv = process.env,
): { allowed: true } | { allowed: false; reason: "non_production_deployment" } {
  const vercelEnv = env.VERCEL_ENV;
  if (
    vercelEnv &&
    vercelEnv !== "production" &&
    env.HONE_SMS_NON_PRODUCTION_SENDS !== "allow"
  ) {
    return { allowed: false, reason: "non_production_deployment" };
  }
  return { allowed: true };
}

export function outboundSmsDeliveryAuthorized(env: NodeJS.ProcessEnv = process.env, account: TwilioAccount = LEGACY_ACCOUNT): boolean {
  return outboundSmsFence(env).allowed && sendingOpen(account, env);
}

function providerErrorCodeOf(parsed: unknown): number | undefined {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const code = (parsed as { code?: unknown }).code;
  return typeof code === "number" && Number.isInteger(code) && code > 0 && code < 100_000_000
    ? code
    : undefined;
}

async function heldByLimit(
  { account, body, appointmentPurpose, from }: Pick<SendSmsParams, "account" | "body" | "appointmentPurpose" | "from">,
): Promise<SendSmsResult | null> {
  // Constraint: when the service chooses From later, reserve for the smaller toll-free parts.
  const route = from === null || isTollFreeNumber(from) ? "toll_free" : "standard";
  const reserved = await reserveText(account, body, appointmentPurpose, route);
  switch (reserved.state) {
    case "open":
      return null;
    case "stopped":
      return { ok: false, error: TEXTING_LIMIT_REACHED, retryable: false, attempt: "none" };
    case "closed":
      return { ok: false, error: TEXTING_NOT_ON, retryable: false, attempt: "none" };
    case "unreadable":
      return { ok: false, error: "texting_limit_not_read", retryable: true, attempt: "refused" };
  }
}

export async function sendSmsSafely(
  params: SendSmsParams,
): Promise<SendSmsResult> {
  const denied = { ok: false, error: "sms_authorization_expired", retryable: false, attempt: "none" } as const;
  const authorize = params.beforeDispatch;
  if (params.appointmentPurpose !== undefined && params.purpose !== undefined) return denied;
  const scopedPurpose = params.account.owner === "hone" ? params.appointmentPurpose : undefined;
  if (params.appointmentPurpose !== undefined && (typeof authorize !== "function" ||
    !["appointment_confirmation", "appointment_reminder_24h", "appointment_reminder_2h"].includes(params.appointmentPurpose))) return denied;
  if ((params.purpose !== undefined || authorize !== undefined) && typeof authorize !== "function") return denied;
  // Security: the sender's destination scope; checked before the fence so a fenced Twin still records it.
  const supportedDestination = isSupportedSmsDestination(params.to);
  if (
    !(params.destinations instanceof Set) ||
    (supportedDestination && !isSmsDestinationInScope(params.to, params.destinations))
  ) {
    return {
      ok: false,
      error: "sms_destination_outside_sender_scope",
      retryable: false,
      attempt: "refused",
    };
  }

  if (!outboundSmsFence().allowed) {
    return {
      ok: false,
      error: "sms_fenced_non_production",
      retryable: false,
      attempt: "none",
    };
  }

  if (!supportedDestination) {
    return {
      ok: false,
      error: "sms_destination_unsupported",
      retryable: false,
      attempt: "refused",
    };
  }


  const credentials = await sendingCredentials(params.account);
  if (!credentials.ok) {
    // Constraint: a key that cannot be read now means nothing was sent, so the text may be tried again.
    return credentials.reason === "key_not_read"
      ? { ok: false, error: "twilio_key_not_read", retryable: true, attempt: "refused" }
      : { ok: false, error: "twilio_not_configured", retryable: false, attempt: "none" };
  }

  const { accountSid, authToken } = credentials;

  const messagingServiceSid = params.messagingServiceSid;
  if (messagingServiceSid !== null && (typeof messagingServiceSid !== "string" || messagingServiceSid.trim() === "")) {
    return {
      ok: false,
      error: "twilio_missing_sender",
      retryable: false,
      attempt: "none",
    };
  }

  const from = params.from;
  const fromUsable = typeof from === "string" && SENDER_E164.test(from);
  if (messagingServiceSid === null ? !fromUsable : from !== null && !fromUsable) {
    return {
      ok: false,
      error: "twilio_missing_sender",
      retryable: false,
      attempt: "none",
    };
  }

  const held = await heldByLimit(params);
  if (held) return held;

  const formBody = new URLSearchParams();
  formBody.set("To", params.to);
  formBody.set("Body", params.body);
  if (messagingServiceSid !== null) formBody.set("MessagingServiceSid", messagingServiceSid);
  if (typeof from === "string") formBody.set("From", from);
  if (params.statusCallbackUrl) {
    formBody.set("StatusCallback", params.statusCallbackUrl);
  }

  const url = `${TWILIO_API_BASE}/Accounts/${encodeURIComponent(
    accountSid,
  )}/Messages.json`;
  const basicAuth = Buffer.from(`${accountSid}:${authToken}`).toString(
    "base64",
  );

  // Security: 0507 also checks the pilot inside the reminder handoff. No asynchronous work may follow that handoff.
  if (scopedPurpose !== undefined && scopedPurpose !== "appointment_confirmation" &&
    !(await scopedTextStillPermitted(params.account, scopedPurpose))) return denied;

  // Security: hold the irreversible handoff until after credentials and the last quota check.
  if (authorize) {
    try {
      if ((await authorize()) !== true) return denied;
    } catch {
      return denied;
    }
  }

  if (scopedPurpose === "appointment_confirmation" && !(await scopedTextStillPermitted(params.account, scopedPurpose))) return denied;

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    TWILIO_SEND_TIMEOUT_MS,
  );

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: formBody.toString(),
      signal: controller.signal,
    });

    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
    }
    const rawSid =
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { sid?: unknown }).sid === "string"
        ? ((parsed as { sid: string }).sid as string)
        : null;
    const sid = rawSid !== null && MESSAGE_SID_RE.test(rawSid) ? rawSid : null;

    if (res.ok && sid) {
      return { ok: true, messageSid: sid };
    }

    if (res.ok) {
      return {
        ok: false,
        error: "twilio_unreadable_success",
        retryable: false,
        attempt: "ambiguous",
      };
    }

    // Constraint: a studio's key can be replaced at Twilio; a refused text was not sent, so it may be tried again.
    const keyReplaced = res.status === 401 && params.account.owner === "hone";
    if (keyReplaced) forgetSubaccountKey(accountSid);
    const retryable = keyReplaced || res.status === 429 || res.status >= 500;
    const errorTag = `twilio_http_${res.status}`;
    return {
      ok: false,
      error: errorTag,
      retryable,
      attempt: res.status >= 500 ? "ambiguous" : "refused",
      providerErrorCode: providerErrorCodeOf(parsed),
    };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      return { ok: false, error: "twilio_timeout", retryable: true, attempt: "ambiguous" };
    }
    const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
    if (typeof code === "string" && PRE_CONNECTION_ERROR_CODES.has(code)) {
      return { ok: false, error: "twilio_unreachable", retryable: true, attempt: "refused" };
    }
    return { ok: false, error: "twilio_network", retryable: true, attempt: "ambiguous" };
  } finally {
    clearTimeout(timeout);
  }
}


type ValidateTwilioParams = {
  authToken: string;
  signature: string;
  url: string;
  formParams: Record<string, string>;
};

export function twilioFormSignature(params: Omit<ValidateTwilioParams, "signature">): string {
  const sortedKeys = Object.keys(params.formParams).sort();
  let payload = params.url;
  for (const key of sortedKeys) {
    payload += key;
    payload += params.formParams[key] ?? "";
  }

  const hmac = crypto.createHmac("sha1", params.authToken);
  hmac.update(payload);
  return hmac.digest("base64");
}

export function validateTwilioFormRequest(
  params: ValidateTwilioParams,
): boolean {
  if (!params.authToken || !params.signature) return false;

  const expected = twilioFormSignature(params);

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(params.signature, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  try {
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}


const STOP_KEYWORDS = new Set<string>([...SMS_OPT_OUT_KEYWORDS, "LEAVE"]);
const START_KEYWORDS = new Set<string>(SMS_START_KEYWORDS);
const HELP_KEYWORDS = new Set<string>(SMS_HELP_KEYWORDS);

const TRAILING_PUNCTUATION = new Set([".", "!", "?", ",", ";", ":"]);

function keywordOf(body: string | null | undefined): string | null {
  if (typeof body !== "string") return null;
  const upper = body.trim().toUpperCase();
  let end = upper.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(upper[end - 1]!)) end -= 1;
  return upper.slice(0, end).trim();
}

const FREE_TEXT_STOP_SET = new Set(FREE_TEXT_STOP_PHRASES);
const FREE_TEXT_CLAUSE_SPLIT = new RegExp(
  `[${FREE_TEXT_CLAUSE_BREAKS.map((b) => b.char.replace(/[\\\]\[^-]/g, "\\$&")).join("")}]`,
);

function plainWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019'`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isFreeTextOptOut(body: string | null | undefined): boolean {
  if (typeof body !== "string") return false;
  const whole = plainWords(body);
  const firstClause = plainWords(body.split(FREE_TEXT_CLAUSE_SPLIT, 1)[0] ?? "");
  return FREE_TEXT_STOP_SET.has(whole) || FREE_TEXT_STOP_SET.has(firstClause);
}

export function isOptOutKeyword(body: string | null | undefined): boolean {
  const k = keywordOf(body);
  if (k === null) return false;
  return STOP_KEYWORDS.has(k) || (k.length === 6 && k.normalize("NFC") === "ARRÊT");
}

export function isStopKeyword(body: string | null | undefined): boolean {
  return isOptOutKeyword(body) || isFreeTextOptOut(body);
}

export function isStartKeyword(body: string | null | undefined): boolean {
  const k = keywordOf(body);
  return k !== null && START_KEYWORDS.has(k);
}

export const PROVIDER_STOP_READ_TIMEOUT_MS = 5_000;
export type ProviderStops = { ok: true; stopSids: string[]; complete: boolean } | { ok: false };

// Constraint: a record that cannot be read in full is never "no STOP"; "complete" is false then.
export async function readProviderStops(credentials: TwilioCredentials, e164: string): Promise<ProviderStops> {
  try {
    const query = new URLSearchParams({ From: e164, PageSize: "1000" });
    const res = await fetch(`${TWILIO_API_BASE}/Accounts/${encodeURIComponent(credentials.accountSid)}/Messages.json?${query}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${credentials.accountSid}:${credentials.authToken}`).toString("base64")}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(PROVIDER_STOP_READ_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false };
    const page = (await res.json()) as { messages?: unknown; next_page_uri?: unknown } | null;
    if (!Array.isArray(page?.messages)) return { ok: false };
    const stopSids: string[] = [];
    let complete = page.next_page_uri === null;
    for (const message of page.messages) {
      const kind = listedMessageKind(message);
      if (kind === "unreadable") complete = false;
      if (kind !== "inbound" || !isStopKeyword(message.body)) continue;
      if (typeof message.sid !== "string" || !message.sid.trim()) complete = false;
      else stopSids.push(message.sid);
    }
    return { ok: true, stopSids, complete };
  } catch {
    return { ok: false };
  }
}


export function isFrenchHelpKeyword(body: string): boolean {
  return keywordOf(body) === "AIDE";
}

export function isHelpKeyword(body: string | null | undefined): boolean {
  const k = keywordOf(body);
  return k !== null && HELP_KEYWORDS.has(k);
}


export function maskedPhone(raw: string | null | undefined): string {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return "(no phone)";
  }
  const trimmed = raw.trim();
  if (trimmed.length <= 4) return "****";
  const head = trimmed.slice(0, 2);
  const tail = trimmed.slice(-2);
  return `${head}***${tail}`;
}
