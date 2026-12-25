import "server-only";
import { outboundSmsFence } from "@/lib/sms/twilio";
import { readStudioSmsCountry } from "@/lib/sms/studio-country";
import { accountForCountry, twilioCredentials } from "@/lib/sms/twilio-account";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { liveMobileVerificationArmed } from "./arming";
import { isSupportedSmsDestination } from "@/lib/sms/phone";
import type {
  MobileVerificationProvider,
  VerificationCheckOutcome,
  VerificationDestination,
  VerificationStartOutcome,
} from "./types";


const VERIFY_BASE = "https://verify.twilio.com/v2";

const TIMEOUT_MS = 10_000;

const CHANNEL = "sms";

type Config = {
  accountSid: string;
  authToken: string;
  serviceSid: string;
};

async function isCanadianStudio(studioId: string): Promise<boolean> {
  try {
    return accountForCountry(await readStudioSmsCountry(createAdminClient(), studioId)) === "ca";
  } catch {
    return false;
  }
}

// Security: codes leave the Canadian account only, so a US studio, or an unreadable country, gets none.
async function readConfig(studioId: string): Promise<Config | null> {
  if (!liveMobileVerificationArmed()) return null;
  const credentials = twilioCredentials("ca");
  const serviceSid = process.env.TWILIO_VERIFY_SERVICE_SID;
  if (!credentials || !serviceSid || !(await isCanadianStudio(studioId))) return null;
  return { ...credentials, serviceSid };
}

type RawResponse = { status: number; json: unknown };

async function post(
  config: Config,
  path: string,
  form: URLSearchParams,
): Promise<RawResponse | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${VERIFY_BASE}/Services/${config.serviceSid}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${config.accountSid}:${config.authToken}`,
        ).toString("base64")}`,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: controller.signal,
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
    }
    return { status: res.status, json };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function statusOf(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const raw = (json as { status?: unknown }).status;
  return typeof raw === "string" ? raw : null;
}

function errorCodeOf(json: unknown): number | null {
  if (!json || typeof json !== "object") return null;
  const raw = (json as { code?: unknown }).code;
  return typeof raw === "number" ? raw : null;
}

const START_RATE_LIMIT_CODES = new Set<number>([20429, 60203, 60212]);
const CHECK_RATE_LIMIT_CODES = new Set<number>([20429, 60212]);
const CHECK_REJECTION_CODES = new Set<number>([60202]);

export class TwilioVerifyProvider implements MobileVerificationProvider {
  async start(destination: VerificationDestination): Promise<VerificationStartOutcome> {
    if (!outboundSmsFence().allowed) return "unavailable";
    const config = await readConfig(destination.studioId);
    if (!config) return "unavailable";
    if (!isSupportedSmsDestination(destination.e164)) return "refused";

    const form = new URLSearchParams();
    form.set("To", destination.e164);
    form.set("Channel", CHANNEL);

    const res = await post(config, "/Verifications", form);
    if (!res) return "unavailable";

    if (res.status === 201 || res.status === 200) {
      return statusOf(res.json) === "pending" ? "started" : "unavailable";
    }

    const code = errorCodeOf(res.json);
    if (code !== null && START_RATE_LIMIT_CODES.has(code)) return "rate_limited";

    if (res.status === 429) return "rate_limited";
    if (res.status === 401 || res.status === 403) {
      return "unavailable";
    }
    if (res.status >= 500) return "unavailable";

    if (res.status >= 400) {
      return "refused";
    }

    return "unavailable";
  }

  async check(
    destination: VerificationDestination,
    code: string,
  ): Promise<VerificationCheckOutcome> {
    const config = await readConfig(destination.studioId);
    if (!config) return "unavailable";

    const form = new URLSearchParams();
    form.set("To", destination.e164);
    form.set("Code", code);

    const res = await post(config, "/VerificationCheck", form);
    if (!res) return "unavailable";

    if (res.status === 200) {
      switch (statusOf(res.json)) {
        case "approved":
          return "approved";
        case "pending":
          return "rejected";
        case "canceled":
          return "rejected";
        default:
          return "unavailable";
      }
    }

    if (res.status === 404) {
      return "rejected";
    }

    const errorCode = errorCodeOf(res.json);
    if (errorCode !== null && CHECK_REJECTION_CODES.has(errorCode)) return "rejected";
    if (errorCode !== null && CHECK_RATE_LIMIT_CODES.has(errorCode)) return "rate_limited";

    if (res.status === 429) return "rate_limited";
    if (res.status === 401 || res.status === 403) return "unavailable";
    if (res.status >= 500) return "unavailable";

    if (res.status >= 400) {
      return "unavailable";
    }

    return "unavailable";
  }
}
