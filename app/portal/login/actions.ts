"use server";

import { submissionId } from "@/lib/actions/submission";

import { waitUntilMinimumElapsed } from "@/lib/portal/login-timing";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import {
  limitPortalMagicLink,
  RATE_LIMIT_MESSAGE,
} from "@/lib/rate-limit/public";
import {
  generateRawToken,
  hashFingerprint,
  hashToken,
} from "@/lib/portal/tokens";
import {
  findActiveClientsForPortalLogin,
  findActiveClientsForStudioPortalLogin,
} from "@/lib/portal/queries";
import { getStudioBySlug } from "@/lib/booking/queries";
import { buildPortalMagicLinkEmail } from "@/lib/email/templates/portal-magic-link";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { studioPortalAccess } from "@/lib/portal/portal-access-gate";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAGIC_LINK_TTL_MS = 60 * 60 * 1000;

const GENERIC_SUCCESS =
  "If that email is on file, we sent a secure link.";

const INVALID_EMAIL = "Please enter a valid email address.";

export type RequestPortalLinkResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

export async function requestPortalMagicLinkAction(
  formData: FormData,
): Promise<RequestPortalLinkResult> {
  const rawEmail = (formData.get("email") ?? "").toString();
  const trimmed = rawEmail.trim();
  if (!trimmed || !EMAIL_RE.test(trimmed)) {
    return { ok: false, error: INVALID_EMAIL };
  }
  const emailNormalized = trimmed.toLowerCase();

  // global behaviour; /portal/login?studio=<slug> resolves the
  const studioSlugRaw = (formData.get("studio_slug") ?? "").toString().trim();
  const studioSlug = studioSlugRaw.length > 0 ? studioSlugRaw : null;

  const hdrs = await headers();

  const gate = await limitPortalMagicLink({
    headers: hdrs,
    email: emailNormalized,
  });
  if (!gate.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  const startedAt = Date.now();

  const ipHash = hashFingerprint(clientIpFromHeaders(hdrs));
  const uaHash = hashFingerprint(hdrs.get("user-agent"));

  let matches: Array<{ studioId: string; clientId: string }>;
  if (studioSlug != null) {
    const studio = await getStudioBySlug(studioSlug);
    if (!studio) {
      logSanitized("portal_login_studio_slug_unknown", {
        emailHash: hashFingerprint(emailNormalized),
      });
      await waitUntilMinimumElapsed(startedAt);
      return { ok: true, message: GENERIC_SUCCESS };
    }
    matches = await findActiveClientsForStudioPortalLogin(
      emailNormalized,
      studio.id,
    );
  } else {
    matches = await findActiveClientsForPortalLogin(emailNormalized);
  }

  if (matches.length === 0) {
    logSanitized("portal_login_request_no_match", {
      emailHash: hashFingerprint(emailNormalized),
      studioSlug,
    });
    await waitUntilMinimumElapsed(startedAt);
    return { ok: true, message: GENERIC_SUCCESS };
  }

  if (matches.length > 1) {
    logSanitized("portal_login_multiple_matches_needs_review", {
      emailHash: hashFingerprint(emailNormalized),
      matchCount: matches.length,
      studioSlug,
    });
    await waitUntilMinimumElapsed(startedAt);
    return { ok: true, message: GENERIC_SUCCESS };
  }

  const admin = createAdminClient();

  let successfulSends = 0;
  for (const match of matches) {
    const access = await studioPortalAccess(admin, match.studioId);
    if (!access.allowed) {
      logSanitized("portal_login_portal_off", {});
      continue;
    }
    const id = submissionId(formData, "portal-login", match.studioId, match.clientId);
    const rawToken = generateRawToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);

    const { error: insertErr } = await admin
      .from("client_portal_magic_links")
      .insert({
        id,
        studio_id: match.studioId,
        client_id: match.clientId,
        token_hash: tokenHash,
        email_normalized: emailNormalized,
        expires_at: expiresAt.toISOString(),
        created_ip_hash: ipHash,
        user_agent_hash: uaHash,
      });
    if (id && insertErr?.code === "23505") continue;
    if (insertErr) {
      logSanitized("portal_login_magic_insert_failed", {
        code: dbErrorCode(insertErr),
      });
      continue;
    }

    const { data: studioRow } = await admin
      .from("studios")
      .select("name")
      .eq("id", match.studioId)
      .maybeSingle();
    const studioName = studioRow?.name?.trim() || "your studio";

    const magicLink = `${getRequiredAppOrigin()}/portal/verify/${rawToken}`;
    const email = buildPortalMagicLinkEmail({
      studioName,
      magicLink,
    });

    const sendResult = await sendEmailSafely({
      studioIdentity: { displayName: studioName, replyTo: null },
      to: trimmed,
      subject: email.subject,
      html: email.html,
      text: email.text,
    });
    if (sendResult.ok) {
      successfulSends += 1;
    } else {
      logSanitized("portal_login_email_send_failed", {
        retryable: sendResult.retryable,
        error: sendResult.error,
      });
    }
  }

  logSanitized("portal_login_request_match", {
    matchCount: matches.length,
    successfulSends,
  });
  await waitUntilMinimumElapsed(startedAt);
  return { ok: true, message: GENERIC_SUCCESS };
}

function clientIpFromHeaders(h: Headers): string {
  const forwarded = h.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = h.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "0.0.0.0";
}

function logSanitized(event: string, detail: Record<string, unknown>) {
  try {
    console.log(
      JSON.stringify({
        event,
        ...detail,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    console.log(event);
  }
}
