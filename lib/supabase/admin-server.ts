import "server-only";
import { createClient } from "@supabase/supabase-js";

// Security: bypasses RLS; use only after verifying the caller, and never from browser code.
export function createAdminClient(headers?: Readonly<Record<string, string>>) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL not set");
  }
  if (!serviceKey) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY not set");
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(headers ? { global: { headers } } : {}),
  });
}
