import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { verifyOptionalEmailOptOutToken } from "@/lib/email/optional-email-opt-out-token";

export type OptOutLinkState =
  | { ok: true; studioId: string; clientId: string; studioName: string }
  | { ok: false };

// Security: the signed token alone names the studio and client; nothing else in the request can widen it.
export async function readOptOutLink(token: string): Promise<OptOutLinkState> {
  const verified = verifyOptionalEmailOptOutToken(token);
  if (!verified.ok) return { ok: false };
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("studios")
    .select("name")
    .eq("id", verified.studioId)
    .maybeSingle();
  if (error) return { ok: false };
  const studio = data as { name: string | null } | null;
  if (!studio?.name) return { ok: false };
  return { ok: true, studioId: verified.studioId, clientId: verified.clientId, studioName: studio.name };
}

export async function recordOptOut(link: Extract<OptOutLinkState, { ok: true }>): Promise<boolean> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("record_client_optional_email_opt_out", {
    p_studio_id: link.studioId,
    p_client_id: link.clientId,
  });
  return !error && data === true;
}
