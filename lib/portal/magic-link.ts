import { generateRawToken, hashToken } from "@/lib/portal/tokens";
import { buildPortalMagicLinkEmail } from "@/lib/email/templates/portal-magic-link";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode } from "@/lib/logging/error-class";
import { studioPortalAccess } from "@/lib/portal/portal-access-gate";
import { clientPortalDisabledMessage } from "@/lib/booking/client-self-service-policy";

export const PORTAL_MAGIC_LINK_TTL_MS = 60 * 60 * 1000;

type PortalAdmin = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export type IssuePortalMagicLinkResult = { ok: true } | { ok: false; error: string };

// Security: 256-bit token, stored only as a SHA-256 hash, single use.
export async function issuePortalMagicLink(
  admin: PortalAdmin,
  input: {
    studioId: string;
    clientId: string;
    email: string;
    studioName?: string;
    submissionId?: string;
    createdIpHash?: string | null;
    userAgentHash?: string | null;
    ttlMs?: number;
  },
): Promise<IssuePortalMagicLinkResult> {
  const access = await studioPortalAccess(admin, input.studioId);
  if (!access.allowed) {
    return {
      ok: false,
      error: access.studioName
        ? clientPortalDisabledMessage(access.studioName)
        : "Client portal access is off for this studio, or could not be confirmed. No link was sent.",
    };
  }
  const rawToken = generateRawToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(
    Date.now() + (input.ttlMs ?? PORTAL_MAGIC_LINK_TTL_MS),
  );

  const { error: insertErr } = await admin
    .from("client_portal_magic_links")
    .insert({
      id: input.submissionId,
      studio_id: input.studioId,
      client_id: input.clientId,
      token_hash: tokenHash,
      email_normalized: input.email.trim().toLowerCase(),
      expires_at: expiresAt.toISOString(),
      created_ip_hash: input.createdIpHash ?? null,
      user_agent_hash: input.userAgentHash ?? null,
    });
  if (input.submissionId && insertErr?.code === "23505") {
    return { ok: false, error: "A link was already requested. Check for the email before sending another." };
  }
  if (insertErr) {
    safeLog.error(
      JSON.stringify({
        event: "portal_magic_link_insert_failed",
        code: dbErrorCode(insertErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not create the portal link. Please try again." };
  }

  const studioName = input.studioName?.trim() || access.studioName?.trim() || "your studio";
  const magicLink = `${getRequiredAppOrigin()}/portal/verify/${rawToken}`;
  const email = buildPortalMagicLinkEmail({ studioName, magicLink });

  const sendResult = await sendEmailSafely({
    studioIdentity: { displayName: studioName, replyTo: null },
    to: input.email,
    subject: email.subject,
    html: email.html,
    text: email.text,
  });
  if (!sendResult.ok) {
    console.error(
      JSON.stringify({
        event: "portal_magic_link_email_failed",
        retryable: sendResult.retryable,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "The portal link email could not be sent. Please try again." };
  }

  safeLog.info(
    JSON.stringify({
      event: "portal_magic_link_sent",
      studioId: input.studioId,
      clientId: input.clientId,
      timestamp: new Date().toISOString(),
    }),
  );
  return { ok: true };
}
