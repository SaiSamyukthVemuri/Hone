"use server";

import { submissionId } from "@/lib/actions/submission";

import { waitUntilMinimumElapsed } from "@/lib/portal/login-timing";
import { limitPortalLinkIp, limitPortalLinkRecipient } from "@/lib/rate-limit/public";
import { headers } from "next/headers";
import { issuePortalMagicLink } from "@/lib/portal/magic-link";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { hashToken } from "@/lib/portal/tokens";
import { createPortalSession } from "@/lib/portal/session";
import { studioPortalAccess } from "@/lib/portal/portal-access-gate";
import { logPortalAccessEvent } from "@/lib/portal/access-events";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

export async function verifyPortalMagicLinkAction(
  formData: FormData,
): Promise<void> {
  const token = (formData.get("token") ?? "").toString();

  if (!token || token.length === 0) {
    redirect("/portal/login");
  }

  const tokenHash = hashToken(token);
  const admin = createAdminClient();

  const { data: link, error: lookupErr } = await admin
    .from("client_portal_magic_links")
    .select(
      "id, studio_id, client_id, email_normalized, expires_at, consumed_at",
    )
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (lookupErr) {
    console.error(
      JSON.stringify({
        event: "portal_verify_post_lookup_failed",
        code: dbErrorCode(lookupErr),
        timestamp: new Date().toISOString(),
      }),
    );
    redirect(`/portal/verify/${token}`);
  }
  if (!link || link.consumed_at != null || !(Date.parse(link.expires_at) > Date.now())) {
    redirect(`/portal/verify/${token}`);
  }

  const { data: clientRow } = await admin
    .from("clients")
    .select("id, studio_id, archived_at, normalized_email")
    .eq("id", link.client_id)
    .eq("studio_id", link.studio_id)
    .maybeSingle();
  if (
    !clientRow ||
    clientRow.archived_at != null ||
    !clientRow.normalized_email ||
    clientRow.normalized_email !== link.email_normalized
  ) {
    redirect(`/portal/verify/${token}`);
  }

  const portalAccess = await studioPortalAccess(admin, link.studio_id);
  if (!portalAccess.allowed) {
    redirect(`/portal/verify/${token}`);
  }

  const { data: consumedRows, error: consumeErr } = await admin
    .from("client_portal_magic_links")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", link.id)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("id");
  if (consumeErr) {
    console.error(
      JSON.stringify({
        event: "portal_verify_post_consume_failed",
        code: dbErrorCode(consumeErr),
        timestamp: new Date().toISOString(),
      }),
    );
    redirect(`/portal/verify/${token}`);
  }
  if (!consumedRows || consumedRows.length === 0) {
    redirect(`/portal/verify/${token}`);
  }

  await logPortalAccessEvent(admin, {
    studioId: link.studio_id,
    clientId: link.client_id,
    eventType: "portal_magic_link_consumed",
  });

  try {
    await createPortalSession({
      studioId: link.studio_id,
      clientId: link.client_id,
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "portal_verify_post_session_create_failed",
        errorClass: thrownErrorClass(err),
        timestamp: new Date().toISOString(),
      }),
    );
    redirect(`/portal/verify/${token}`);
  }

  redirect("/portal");
}

export type RecoveryState = "ready" | "requested" | "limited";

export async function requestReplacementPortalLink(
  _previous: RecoveryState,
  formData: FormData,
): Promise<RecoveryState> {
  const gate = await limitPortalLinkIp(await headers());
  if (!gate.allowed) return "limited";

  const token = formData.get("token");
  const startedAt = Date.now();
  try {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return "requested";
    const admin = createAdminClient();
    const { data: link, error } = await admin
      .from("client_portal_magic_links")
      .select("studio_id, client_id")
      .eq("token_hash", hashToken(token))
      .maybeSingle();
    if (error) throw error;
    if (!link) return "requested";

    const { data: client, error: clientError } = await admin
      .from("clients")
      .select("normalized_email")
      .eq("id", link.client_id)
      .eq("studio_id", link.studio_id)
      .is("archived_at", null)
      .maybeSingle();
    if (clientError) throw clientError;
    const email = client?.normalized_email;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "requested";
    const recipient = await limitPortalLinkRecipient(email);
    if (!recipient.allowed) return "requested";
    await issuePortalMagicLink(admin, {
      submissionId: submissionId(formData, "portal-recovery", link.studio_id, link.client_id),
      studioId: link.studio_id,
      clientId: link.client_id,
      email,
    });
    return "requested";
  } catch (err) {
    console.error(JSON.stringify({
      event: "portal_link_recovery_failed",
      code: dbErrorCode(err),
    }));
    return "requested";
  } finally {
    await waitUntilMinimumElapsed(startedAt);
  }
}
