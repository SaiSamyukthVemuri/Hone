import "server-only";
import { createClient } from "@/lib/supabase/server";

export const RECENT_SIGN_IN_MINUTES = 15;

// Security: this reads when THIS session signed in, from the verified token. Unreadable is not recent.
export async function signedInRecently(now: number = Date.now()): Promise<boolean> {
  const { data, error } = await (await createClient()).auth.getClaims();
  const methods = !error && data && Array.isArray(data.claims.amr) ? (data.claims.amr as unknown[]) : [];
  const times = methods.map((m) => (m && typeof m === "object" ? (m as { timestamp?: unknown }).timestamp : null)).filter((t) => typeof t === "number");
  if (times.length === 0) return false;
  const age = now - Math.max(...times) * 1000;
  return age >= -60_000 && age <= RECENT_SIGN_IN_MINUTES * 60_000;
}
