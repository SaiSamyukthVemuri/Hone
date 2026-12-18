import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPhoneSuppressedPhoneWide } from "./suppression";
import {
  readClientSuppressionCandidates,
  readProspectSuppressionCandidates,
} from "./suppression-candidates";

export type PhoneSuppressionAnswer = { ok: true; suppressed: boolean } | { ok: false };

export async function lookupPhoneWideSuppression(
  admin: SupabaseClient,
  phone: string,
): Promise<PhoneSuppressionAnswer> {
  const [clients, prospects] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
  ]);
  if (!clients.ok || !prospects.ok) return { ok: false };
  return {
    ok: true,
    suppressed: isPhoneSuppressedPhoneWide({
      candidates: [...clients.candidates, ...prospects.candidates],
      phone,
    }),
  };
}
