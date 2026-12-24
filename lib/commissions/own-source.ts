import "server-only";

import { dbErrorCode } from "@/lib/logging/error-class";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

import type { Source } from "./book";

// Security: pass the signed-in person's own id, and render only their lines: the rest can show a colleague's pay.
export async function loadOwnSource(studioId: string, signedInPractitionerId: string): Promise<Source | null> {
  const { data, error } = await createAdminClient().rpc("commission_own_source", { p_studio_id: studioId, p_practitioner_id: signedInPractitionerId, p_livemode: inferStripeLivemode() });
  if (error) throw new Error(`Failed to load earnings: ${dbErrorCode(error)}`);
  return (data as Source | null) ?? null;
}
