import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { US_SMS_PILOT, type PilotChoices, type PilotReceipt } from "./us-sms-pilot-copy";
import type { UsTextingEntitlement } from "./us-texting-entitlement";

type Grant = { grantId: string; receipt: PilotReceipt };
const id = (value: unknown): value is string => typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) && value !== "00000000-0000-0000-0000-000000000000";

export function pilotMayAccept(access: UsTextingEntitlement | null): boolean {
  return access === "no_plan" || access === "out_of_scope";
}

export function samePilotChoices(left: PilotChoices, right: PilotChoices): boolean {
  return US_SMS_PILOT.kinds.every(([key]) => left[key] === right[key]);
}

// Constraint: 0740 keeps at least one choice on every accepted grant, even after it ends.
export function ordinaryUsTextFunding(
  access: UsTextingEntitlement | null, pilot: Awaited<ReturnType<typeof readUsSmsPilot>>,
): boolean {
  if (access !== "paid" && access !== "sponsored") return false;
  if (typeof pilot === "string") return pilot === "unavailable";
  const { state, choices, expiresAt } = pilot.receipt;
  return (state === "offered" || state === "revoked" || (state === "expired" && Date.parse(expiresAt) <= Date.now())) &&
    US_SMS_PILOT.kinds.every(([key]) => choices[key] === false);
}

// Security: the grant and owner stay on the server. Rebuild the offer from a fresh read on submit.
export async function readUsSmsPilot(
  admin: SupabaseClient, studio: string, owner: string,
): Promise<Grant | "unavailable" | "unreadable"> {
  if (!id(studio) || !id(owner)) return "unreadable";
  try {
    const { data, error } = await admin.rpc("read_us_sms_pilot", { p_studio_id: studio, p_owner_user_id: owner });
    if (error || !data || typeof data !== "object" || Array.isArray(data)) return "unreadable";
    const { state, grant_id, expires_at, terms_version, max_parts, confirmations, reminder_24h, reminder_2h } = data;
    if (state === "unavailable" && Object.keys(data).length === 1) return "unavailable";
    if (Object.keys(data).length !== 8 || !id(grant_id) || terms_version !== US_SMS_PILOT.version ||
        (state !== "offered" && state !== "accepted" && state !== "revoked" && state !== "expired") ||
        !Number.isInteger(max_parts) || max_parts < 1 || max_parts > 500 ||
        typeof confirmations !== "boolean" || typeof reminder_24h !== "boolean" || typeof reminder_2h !== "boolean" ||
        typeof expires_at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(expires_at) ||
        new Date(expires_at).toISOString() !== expires_at) return "unreadable";
    const remaining = Date.parse(expires_at) - Date.now();
    const selected = confirmations || reminder_24h || reminder_2h;
    if (remaining > 720 * 3_600_000 || ((state === "offered" || state === "accepted") && remaining <= 0) ||
        (state === "offered" && selected) || (state === "accepted" && !selected)) return "unreadable";
    const choices = { confirmations, reminder_24h, reminder_2h };
    const proof = createHash("sha256").update(JSON.stringify([
      studio, owner, grant_id, state, expires_at, max_parts, choices, US_SMS_PILOT,
    ])).digest("hex");
    return {
      grantId: grant_id,
      receipt: { state, proof, termsVersion: US_SMS_PILOT.version, maxParts: max_parts, expiresAt: expires_at, choices },
    };
  } catch {
    return "unreadable";
  }
}
