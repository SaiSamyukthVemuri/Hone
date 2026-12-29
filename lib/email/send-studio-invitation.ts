import { isE2eFakeResendEnabled, isHarnessRecipient, type MinimalEmailTransport } from "@/lib/email/e2e-fake-resend";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { WELCOME_PRODUCTION_ORIGIN, welcomeRecipientAllowed } from "@/lib/email/send-studio-welcome";
import { buildStudioInvitationEmail, type StudioInvitationParams } from "@/lib/email/templates/studio-invitation";
import { attemptVerdict, outcomeFromProviderResult } from "@/lib/platform-alerts/retry";
import { parseBillingAcceptanceEmails } from "@/lib/subscriptions/plans";

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
export type InvitationMailDeps = { rpc: Rpc; transport: MinimalEmailTransport | null; origin: string; testRecipients?: string; fake?: boolean };
export type InvitationMailResult = "sent" | "failed" | "uncertain" | "pending" | "none" | "unavailable";
type Payload = { from: string; to: string; subject: string; html: string; text: string };

export const studioMessagePayload = (to: string, { subject, html, text }: { subject: string; html: string; text: string }): Payload => ({ from: FROM_ADDRESS, to, subject, html, text });
export const studioInvitationPayload = ({ to, ...params }: StudioInvitationParams & { to: string }): Payload => studioMessagePayload(to, buildStudioInvitationEmail(params));

// Security: outside production only the test inbox and HONE_INVITE_TEST_RECIPIENTS get mail.
export function invitationRecipientAllowed(origin: string, address: string, testRecipients: string | undefined): boolean {
  if (welcomeRecipientAllowed(origin, address)) return true;
  if (origin.replace(/\/+$/, "") === WELCOME_PRODUCTION_ORIGIN) return false;
  return parseBillingAcceptanceEmails(testRecipients).has(address.trim().toLowerCase());
}

const mark = (code: string) => console.error(`studio_invitation_email:${code}`);

function readClaim(data: unknown): { id: string; lease: string; payload: Payload } | null {
  const claim = data as { id?: unknown; lease?: unknown; payload?: Record<string, unknown> } | null;
  const payload = claim?.payload;
  if (typeof claim?.id !== "string" || typeof claim.lease !== "string" || !payload) return null;
  const whole = (["from", "to", "subject", "html", "text"] as const).every((key) => typeof payload[key] === "string" && payload[key] !== "");
  return whole ? { id: claim.id, lease: claim.lease, payload: payload as Payload } : null;
}

// Constraint: without a clear answer a message becomes uncertain and is never sent again by itself.
export async function deliverStudioMessage(messageId: string | null, deps: InvitationMailDeps): Promise<InvitationMailResult> {
  let claim: ReturnType<typeof readClaim>;
  try {
    const { data, error } = await deps.rpc("claim_studio_message", { p_message: messageId });
    if (error) throw new Error("claim");
    if (!data) return "none";
    claim = readClaim(data);
  } catch {
    mark("claim_failed");
    return "unavailable";
  }
  if (!claim) {
    mark("unreadable_message");
    return "unavailable";
  }
  const { id, lease, payload } = claim;
  const finish = async (outcome: "sent" | "failed" | "uncertain" | "retry", providerId: string | null, code: string | null): Promise<InvitationMailResult> => {
    try {
      const { data, error } = await deps.rpc("finish_studio_message", { p_message: id, p_lease: lease, p_outcome: outcome, p_provider_id: providerId, p_error: code });
      if (!error && (data === "sent" || data === "failed" || data === "uncertain" || data === "pending")) return data;
    } catch {
    }
    mark("finish_failed");
    return "uncertain";
  };
  if (!invitationRecipientAllowed(deps.origin, payload.to, deps.testRecipients) && !(deps.fake && isHarnessRecipient(payload.to))) {
    mark("recipient_refused");
    return finish("failed", null, "recipient_not_allowed");
  }
  if (!deps.transport) return finish("failed", null, "not_configured");
  let result: Awaited<ReturnType<MinimalEmailTransport["emails"]["send"]>>;
  try {
    result = await deps.transport.emails.send(
      { from: payload.from, to: payload.to, subject: payload.subject, html: payload.html, text: payload.text },
      { idempotencyKey: "hone-studio-invitation/" + id },
    );
  } catch {
    mark("send_unconfirmed");
    return finish("uncertain", null, "no_answer");
  }
  const outcome = outcomeFromProviderResult(result);
  if (outcome.status === "accepted") return finish("sent", outcome.messageId, null);
  if (outcome.status === "ambiguous") {
    mark("send_unconfirmed");
    return finish("uncertain", null, outcome.reason);
  }
  mark("provider_rejected");
  // Constraint: under a key the provider already used, a refusal can mean the first try went out.
  if (outcome.code === "invalid_idempotent_request") return finish("uncertain", null, outcome.code);
  return finish(attemptVerdict(outcome) === "final" ? "failed" : "retry", null, outcome.code ?? "provider_refused");
}

export function studioMailDeps(admin: { rpc: Rpc }, origin: string): InvitationMailDeps {
  return {
    rpc: (fn, args) => admin.rpc(fn, args), transport: getResendTransport(), origin,
    testRecipients: process.env.HONE_INVITE_TEST_RECIPIENTS, fake: isE2eFakeResendEnabled(),
  };
}

export async function drainStudioMessages(deps: InvitationMailDeps, max = 10): Promise<number> {
  let sent = 0;
  for (let n = 0; n < max; n++) {
    const result = await deliverStudioMessage(null, deps);
    if (result === "none" || result === "unavailable") break;
    if (result === "sent") sent++;
  }
  return sent;
}
