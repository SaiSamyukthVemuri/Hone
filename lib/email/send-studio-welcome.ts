// The ONE "Welcome to Hone" email per studio (Sam, 6 Dec, #1878), through migration 0430's service-role commands:
// owe_studio_welcome_email (the admin create action; paid provisioning owes it inside its own transaction),
// claim_studio_welcome_email, freeze_studio_welcome_email and finish_studio_welcome_email.
//
// One row per studio, ever; 'sent' is terminal. The provider idempotency key is the row's delivery_key, and the message
// sent under it is FROZEN by the row on the first attempt: every retry under that key sends those exact bytes, even if the
// owner has renamed the studio since (Codex P2 4819923160). The row stops being retried 23 hours after its first send,
// inside the provider's 24-hour key window (Codex P2 4819923167; 0430).
//   * accepted by the provider          -> finish(sent): never claimed again;
//   * a definite provider rejection     -> finish(not sent): owed again after a short wait, under a NEW key and message;
//   * no answer (exception, lost reply) -> NOT finished: the ten-minute lease lapses and the retry reuses the SAME key and
//     or "same key, different payload"     the same frozen message, so a send that did reach the provider is not repeated.
// Sent through the existing transport (getResendTransport: Resend, or the E2E fake, which is refused when deployed) from
// FROM_ADDRESS. NEVER THROWS: studio creation and the billing webhook never depend on email. Logs carry fixed codes only,
// never the recipient, the studio name or a provider error.
//
// RECIPIENT GUARD (OPS, 6 Dec, fail-closed): a real owner address is mailed ONLY from the production origin. Every other
// origin (the Twin, local, unset, malformed) mails only Resend's test inbox domain, resend.dev. A refused row is never sent
// and never marked sent: it stays owed until its attempts run out. The only other exception is the E2E fake transport (no
// network, refused when deployed) addressing an exact @harness.local recipient. Only this sender has the guard.

import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { isE2eFakeResendEnabled, isHarnessRecipient, type MinimalEmailTransport } from "@/lib/email/e2e-fake-resend";
import { CANONICAL_HOST } from "@/lib/marketing/content";
import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";
import { parsePlanKey } from "@/lib/subscriptions/plans";
import { outcomeFromProviderResult } from "@/lib/platform-alerts/retry";

export type StudioWelcomeClaim = {
  studio: string;
  studio_name: string | null;
  plan: string;
  source: "paid" | "admin";
  recipient: string | null;
  owner_name: string | null;
  invited: boolean;
  delivery_key: string;
  lease: string;
};

export type StudioWelcomeResult = "sent" | "none" | "retry" | "refused" | "not_configured" | "unavailable";

/** The one origin from which a welcome email may reach a real owner. */
export const WELCOME_PRODUCTION_ORIGIN: string = CANONICAL_HOST;
const TEST_INBOX_DOMAIN = "resend.dev";
const HARNESS_DOMAIN = "harness.local";

/**
 * Fail-closed: may a welcome email go to `address` from a deployment whose app origin is `origin`? From exactly the
 * production origin, any single well-formed address; from anywhere else (including no or a malformed origin), only an
 * address whose domain is EXACTLY resend.dev. Look-alikes (resend.dev.evil.com, xresend.dev) are refused, and the E2E
 * harness domain (harness.local) is refused from every origin: only the active fake transport may address it.
 */
export function welcomeRecipientAllowed(origin: string | null | undefined, address: string | null | undefined): boolean {
  if (typeof address !== "string" || !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(address)) return false;
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  // The E2E harness domain is never a real recipient, from any origin; only the fake transport may address it (below).
  if (domain === HARNESS_DOMAIN) return false;
  if (typeof origin === "string" && origin.replace(/\/+$/, "") === WELCOME_PRODUCTION_ORIGIN) return true;
  return domain === TEST_INBOX_DOMAIN;
}

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
export type StudioWelcomeDeps = {
  rpc: Rpc;
  transport: MinimalEmailTransport | null;
  origin: string;
  /** True only when the transport is the E2E fake (sends nothing; refused when deployed). */
  fake?: boolean;
};

function mark(code: string): void {
  console.error(`studio_welcome_email:${code}`);
}

type WelcomeMessage = { from: string; to: string; subject: string; html: string; text: string };

/** The message the row froze for its key, or null: exactly five non-empty strings, nothing else trusted. */
function frozenMessage(data: unknown): WelcomeMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  const fields = ["from", "to", "subject", "html", "text"] as const;
  if (!fields.every((k) => typeof d[k] === "string" && (d[k] as string).length > 0)) return null;
  // A fixed field order, never a spread of the stored jsonb, so the bytes handed to the provider do not depend on key order.
  return { from: d.from as string, to: d.to as string, subject: d.subject as string, html: d.html as string, text: d.text as string };
}

function recipientAllowed(deps: StudioWelcomeDeps, address: string): boolean {
  return welcomeRecipientAllowed(deps.origin, address) || Boolean(deps.fake && isHarnessRecipient(address));
}

/** Claim, send and settle ONE owed welcome email: this studio's (studioId) or the oldest due one (null). */
export async function deliverStudioWelcome(studioId: string | null, deps: StudioWelcomeDeps): Promise<StudioWelcomeResult> {
  let claim: StudioWelcomeClaim | null;
  try {
    const { data, error } = await deps.rpc("claim_studio_welcome_email", { p_studio: studioId });
    if (error) {
      mark("claim_failed");
      return "unavailable";
    }
    claim = (data ?? null) as StudioWelcomeClaim | null;
  } catch {
    mark("claim_failed");
    return "unavailable";
  }
  if (!claim) return "none";
  const finish = async (sent: boolean) => {
    try {
      const { data, error } = await deps.rpc("finish_studio_welcome_email", {
        p_studio: claim!.studio,
        p_lease: claim!.lease,
        p_sent: sent,
      });
      return !error && data === true;
    } catch {
      return false;
    }
  };
  if (!claim.recipient) {
    // No owner and no pending owner invitation to address: owed again later (at most ten attempts in all).
    mark("no_recipient");
    await finish(false);
    return "retry";
  }
  if (!recipientAllowed(deps, claim.recipient)) {
    // Not from production, and not a test inbox: never sent, never marked sent. Nothing is finished, so the row stays owed
    // (its lease lapses and the attempt counts toward the ten).
    mark("recipient_refused");
    return "refused";
  }
  if (!deps.transport) {
    // Not configured (local and preview): nothing sent, nothing finished; the lease lapses.
    return "not_configured";
  }
  const mail = buildStudioWelcomeEmail({
    studioId: claim.studio,
    studioName: claim.studio_name ?? "",
    ownerName: claim.owner_name,
    plan: parsePlanKey(claim.plan),
    invited: claim.invited,
    paid: claim.source === "paid",
    origin: deps.origin,
  });
  // Freeze this message for the row's key, or read back the one already frozen; it is what the provider gets. No frozen
  // message (the lease was lost, or 23 hours have passed since the first send) means nothing is sent.
  let message: WelcomeMessage | null = null;
  try {
    const { data, error } = await deps.rpc("freeze_studio_welcome_email", {
      p_studio: claim.studio,
      p_lease: claim.lease,
      p_payload: { from: FROM_ADDRESS, to: claim.recipient, subject: mail.subject, html: mail.html, text: mail.text },
    });
    message = error ? null : frozenMessage(data);
  } catch {
    message = null;
  }
  if (!message) {
    mark("freeze_refused");
    return "retry";
  }
  if (!recipientAllowed(deps, message.to)) {
    // The frozen recipient meets the same guard as the claimed one.
    mark("recipient_refused");
    return "refused";
  }
  let result: Awaited<ReturnType<MinimalEmailTransport["emails"]["send"]>>;
  try {
    result = await deps.transport.emails.send(
      { from: message.from, to: message.to, subject: message.subject, html: message.html, text: message.text },
      { idempotencyKey: "hone-studio-welcome/" + claim.delivery_key },
    );
  } catch {
    mark("send_unconfirmed");
    return "retry";
  }
  // One classifier for a provider's answer (lib/platform-alerts/retry.ts). Only a DEFINITE rejection settles the row as not
  // sent, which hands it a new delivery key. An ambiguous answer (resend's returned "application_error" when fetch fails or a
  // response cannot be read, a concurrent request, no message id) may have been accepted: like a thrown send it is left to
  // its lease with the SAME key, so the provider deduplicates the retry instead of mailing a second welcome. So is
  // "invalid_idempotent_request" (this key, a different payload): this key's message may already have been accepted, so it
  // is never a reason to rotate the key here (Codex P2 4819923160). The shared classifier keeps it terminal for other senders.
  const outcome = outcomeFromProviderResult(result);
  if (outcome.status === "rejected" && outcome.code !== "invalid_idempotent_request") {
    mark("provider_rejected");
    await finish(false);
    return "retry";
  }
  if (outcome.status !== "accepted") {
    mark("send_unconfirmed");
    return "retry";
  }
  if (!(await finish(true))) mark("finish_failed");
  return "sent";
}

/** The production wiring: the service-role client, the configured transport and this deployment's origin. */
export function studioWelcomeDeps(
  admin: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> },
  origin: string,
): StudioWelcomeDeps {
  return { rpc: (fn, args) => admin.rpc(fn, args), transport: getResendTransport(), origin, fake: isE2eFakeResendEnabled() };
}

/** Drain up to `max` owed welcome emails (the cron and the billing webhook). Never throws. */
export async function drainStudioWelcomes(deps: StudioWelcomeDeps, max = 10): Promise<number> {
  let sent = 0;
  for (let n = 0; n < max; n++) {
    const result = await deliverStudioWelcome(null, deps);
    if (result === "sent") sent++;
    // A refused or retried row is leased for ten minutes, so the next claim is a different studio's.
    if (result !== "sent" && result !== "retry" && result !== "refused") break;
  }
  return sent;
}
