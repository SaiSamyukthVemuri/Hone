import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pilotConsentMask } from "./appointment-sms-copy";
import { consentPurposes, matchesPilotReceipt } from "./client-sms-availability";
import { ledgerPhoneMode } from "./phone-hash";

type RenewalScope = { studioId: string; clientId: string; phone: string; email: string | null };
type PersonalRenewal = RenewalScope & {
  revision: string;
  wordingText: string;
  wordingVersion: string;
  source: "client_portal" | "practitioner_requested";
  sessionId: string | null;
};

const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

function renewalArgs(scope: RenewalScope) {
  if (!uuid(scope.studioId) || !uuid(scope.clientId) || typeof scope.phone !== "string" || !/^\+[1-9]\d{7,14}$/.test(scope.phone)) return null;
  if (scope.email !== null && typeof scope.email !== "string") return null;
  const email = scope.email?.trim() ?? "";
  if (email && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return null;
  const mode = ledgerPhoneMode(scope.phone);
  // Security: renewal needs the full STOP history even during a plaintext-to-hash transition.
  if (!mode.ok || !mode.hashed) return null;
  return {
    p_studio_id: scope.studioId,
    p_client_id: scope.clientId,
    p_phone: scope.phone,
    p_email: email,
    p_phone_hashes: mode.hashed.p_phone_hashes,
    p_key_ids: mode.hashed.p_key_ids,
  };
}

export async function readPersonalRenewal(admin: SupabaseClient, scope: RenewalScope): Promise<{ revision: string } | null> {
  try {
    const args = renewalArgs(scope);
    if (!args) return null;
    const { data, error } = await admin.rpc("sms_renewal_context", args);
    if (error !== null || !data || typeof data !== "object" || Array.isArray(data) || !uuid(data.revision)) return null;
    return { revision: data.revision };
  } catch {
    return null;
  }
}

export async function confirmPersonalRenewal(admin: SupabaseClient, input: PersonalRenewal): Promise<boolean> {
  try {
    const args = renewalArgs(input);
    if (!args || !uuid(input.revision)) return false;
    if (input.source === "client_portal") {
      if (!uuid(input.sessionId)) return false;
    } else if (input.source !== "practitioner_requested" || !args.p_email || input.sessionId !== null) return false;
    const expected = consentPurposes(input.wordingVersion).length;
    if (!expected) return false;
    if (typeof input.wordingText !== "string" || !input.wordingText.trim() || input.wordingText.includes("\0")) return false;
    if (pilotConsentMask(input.wordingVersion) && !matchesPilotReceipt(input.wordingVersion, input.wordingText)) return false;
    const { data, error } = await admin.rpc("renew_appointment_sms_consent", {
      ...args,
      p_revision: input.revision,
      p_wording_text: input.wordingText,
      p_wording_version: input.wordingVersion,
      p_source: input.source,
      p_session_id: input.sessionId,
    });
    return error === null && data === expected;
  } catch {
    return false;
  }
}
