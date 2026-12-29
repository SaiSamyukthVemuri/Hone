"use server";

import { submissionId, SUBMISSION_REQUIRED } from "@/lib/actions/submission";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { limitPortalMagicLink, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { generateRawToken, hashFingerprint, hashToken } from "@/lib/portal/tokens";
import { getStudioBySlug } from "@/lib/booking/queries";
import { buildPortalMagicLinkEmail } from "@/lib/email/templates/portal-magic-link";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { studioPortalAccess } from "@/lib/portal/portal-access-gate";
import { waitUntilMinimumElapsed } from "@/lib/portal/login-timing";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNUP_LINK_TTL_MS = 60 * 60 * 1000;

export type BookingSignupResult = { ok: true; message: string } | { ok: false; error: string };

const SENT = "Use the secure link in your email to continue booking. If it hasn’t arrived, request another link.";

function log(event: string, detail: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ event, ...detail, timestamp: new Date().toISOString() }));
}

function clientIp(h: Headers): string | null {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || null;
}

// Security: one answer for every outcome, so the form never reveals whether an address is a client.
export async function requestBookingSignupAction(formData: FormData): Promise<BookingSignupResult> {
  const slug = (formData.get("slug") ?? "").toString().trim();
  const rawEmail = (formData.get("email") ?? "").toString().trim();
  const fullName = (formData.get("name") ?? "").toString().trim();
  const phone = (formData.get("phone") ?? "").toString().trim();
  const serviceId = (formData.get("service_id") ?? "").toString().trim();
  const startsAtRaw = (formData.get("starts_at") ?? "").toString().trim();

  if (!rawEmail || !EMAIL_RE.test(rawEmail) || rawEmail.length > 320) {
    return { ok: false, error: "Please enter a valid email address." };
  }
  if (fullName.length < 1 || fullName.length > 200) return { ok: false, error: "Please enter your name." };
  if (phone.length < 7 || phone.length > 40) return { ok: false, error: "Please enter a phone number." };
  const startsAt = startsAtRaw ? new Date(startsAtRaw) : null;
  const slot =
    UUID_RE.test(serviceId) && startsAt && !Number.isNaN(startsAt.getTime())
      ? { serviceId, startsAt: startsAt.toISOString() }
      : null;

  const email = rawEmail.toLowerCase();
  const hdrs = await headers();
  const gate = await limitPortalMagicLink({ headers: hdrs, email });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };
  const startedAt = Date.now();

  const studio = await getStudioBySlug(slug);
  if (!studio || studio.booking_steps_v6_enabled !== true) {
    await waitUntilMinimumElapsed(startedAt);
    return { ok: false, error: "Online booking is not available here right now." };
  }

  const admin = createAdminClient();
  const access = await studioPortalAccess(admin, studio.id);
  if (!access.allowed) {
    log("booking_signup_portal_off");
    await waitUntilMinimumElapsed(startedAt);
    return { ok: true, message: SENT };
  }

  const id = submissionId(formData, "booking-signup", studio.id, email);
  if (!id) return SUBMISSION_REQUIRED;
  const rawToken = generateRawToken();
  const { error } = await admin.from("client_portal_signup_links").insert({
    id,
    studio_id: studio.id,
    token_hash: hashToken(rawToken),
    email_normalized: email,
    full_name: fullName,
    phone,
    service_id: slot?.serviceId ?? null,
    starts_at: slot?.startsAt ?? null,
    expires_at: new Date(Date.now() + SIGNUP_LINK_TTL_MS).toISOString(),
    created_ip_hash: hashFingerprint(clientIp(hdrs)),
    user_agent_hash: hashFingerprint(hdrs.get("user-agent")),
  });
  if (error?.code === "23505") {
    await waitUntilMinimumElapsed(startedAt);
    return { ok: true, message: SENT };
  }
  if (error) {
    log("booking_signup_insert_failed", { code: dbErrorCode(error) });
    await waitUntilMinimumElapsed(startedAt);
    return { ok: false, error: "We couldn't send your link. Please try again." };
  }

  const studioName = studio.name?.trim() || "your studio";
  const message = buildPortalMagicLinkEmail({
    studioName,
    magicLink: `${getRequiredAppOrigin()}/portal/signup/${rawToken}`,
  });
  const sent = await sendEmailSafely({
    studioIdentity: { displayName: studioName, replyTo: null },
    to: rawEmail,
    subject: message.subject,
    html: message.html,
    text: message.text,
  });
  if (!sent.ok) log("booking_signup_email_failed", { retryable: sent.retryable, error: sent.error });
  await waitUntilMinimumElapsed(startedAt);
  return { ok: true, message: SENT };
}
