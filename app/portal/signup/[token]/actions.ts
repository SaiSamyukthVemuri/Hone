"use server";

import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { hashToken } from "@/lib/portal/tokens";
import { createPortalSession, destroyPortalSession } from "@/lib/portal/session";
import { studioPortalAccess } from "@/lib/portal/portal-access-gate";
import { logPortalAccessEvent } from "@/lib/portal/access-events";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

type Consumed = {
  result: string;
  studio_id: string | null;
  client_id: string | null;
  service_id: string | null;
  starts_at: string | null;
};

function log(event: string, detail: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ event, ...detail, timestamp: new Date().toISOString() }));
}

// Security: the link proves the address; the command creates a client only while the studio takes new clients.
export async function verifyPortalSignupAction(formData: FormData): Promise<void> {
  const token = (formData.get("token") ?? "").toString();
  if (!token) redirect("/portal/login");
  const admin = createAdminClient();

  const { data, error } = await admin.rpc("consume_portal_signup_link", { p_token_hash: hashToken(token) });
  const row = (Array.isArray(data) ? data[0] : data) as Consumed | null;
  if (error || !row) {
    log("portal_signup_consume_failed", { code: dbErrorCode(error) });
    redirect(`/portal/signup/${token}?state=retry`);
  }
  if ((row.result !== "created" && row.result !== "existing") || !row.studio_id || !row.client_id) {
    redirect(`/portal/signup/${token}?state=${row.result === "admission_refused" ? "closed" : "used"}`);
  }

  const access = await studioPortalAccess(admin, row.studio_id);
  if (!access.allowed) redirect(`/portal/signup/${token}?state=off`);

  const { data: studio, error: studioError } = await admin.from("studios").select("slug").eq("id", row.studio_id).maybeSingle();
  const slug = studioError ? null : ((studio?.slug as string | undefined) ?? null);

  await logPortalAccessEvent(admin, {
    studioId: row.studio_id,
    clientId: row.client_id,
    eventType: "portal_magic_link_consumed",
  });

  try {
    await destroyPortalSession();
    await createPortalSession({ studioId: row.studio_id, clientId: row.client_id });
  } catch (err) {
    log("portal_signup_session_create_failed", { errorClass: thrownErrorClass(err) });
    redirect(`/portal/signup/${token}?state=retry`);
  }

  if (!slug) redirect("/portal");
  let holdId: string | null = null;
  if (row.service_id && row.starts_at) {
    const { data: held, error: holdErr } = await admin.rpc("create_public_booking_hold", {
      p_studio_id: row.studio_id,
      p_client_id: row.client_id,
      p_service_id: row.service_id,
      p_starts_at: row.starts_at,
      p_practitioner_id: null,
    });
    const h = (Array.isArray(held) ? held[0] : held) as { result: string; hold_id: string | null } | null;
    if (holdErr) log("portal_signup_hold_failed", { code: dbErrorCode(holdErr) });
    if (h?.result === "created" && h.hold_id) holdId = h.hold_id;
  }
  redirect(holdId ? `/book/${slug}/visit/finish?hold=${holdId}` : `/book/${slug}/visit`);
}
