import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { FROM_ADDRESS } from "@/lib/email/client";
import { isTestInbox, recipientAllowed, studioWelcomeDeps, type StudioWelcomeDeps } from "@/lib/email/send-studio-welcome";
import { buildTextingEmail, type TextingEmail } from "@/lib/email/templates/texting-setup";
import { outcomeFromProviderResult } from "@/lib/platform-alerts/retry";
import { createAdminClient } from "@/lib/supabase/admin-server";

type Claim = {
  id: string;
  lease: string;
  studio_name: string | null;
  kind: "ready" | "needs_changes" | "reminder";
  step: string;
  title: string | null;
  body: string | null;
  recipient: string;
};

const MAX_PER_RUN = 25;

function mark(code: string): void {
  console.error(`texting_email:${code}`);
}

function messageOf(claim: Claim): TextingEmail["message"] | null {
  if (claim.kind === "reminder") return { kind: "reminder", step: claim.step === "correction" ? "correction" : "setup" };
  return claim.title && claim.body ? { kind: "news", title: claim.title, body: claim.body } : null;
}

async function send(claim: Claim, deps: StudioWelcomeDeps): Promise<boolean> {
  const finish = async (sent: boolean) => {
    const { error } = await deps.rpc("finish_studio_texting_email", { p_id: claim.id, p_lease: claim.lease, p_sent: sent });
    if (error) mark("finish_failed");
  };
  const message = messageOf(claim);
  if (!message || !deps.transport || !recipientAllowed(deps, claim.recipient)) {
    mark(message ? "not_sendable_here" : "no_message");
    await finish(false);
    return false;
  }
  const mail = buildTextingEmail({ studioName: claim.studio_name ?? "", origin: deps.origin, message });
  // Constraint: an answer that never came keeps its hold, and the next try repeats the same delivery key.
  const result = await deps.transport.emails.send({ from: FROM_ADDRESS, to: claim.recipient, ...mail, subject: (isTestInbox(deps, claim.recipient) ? "[Test] " : "") + mail.subject }, { idempotencyKey: `hone-texting/${claim.id}` });
  const { status } = outcomeFromProviderResult(result);
  if (status === "accepted") {
    await finish(true);
    return true;
  }
  mark(status === "rejected" ? "provider_rejected" : "send_unconfirmed");
  if (status === "rejected") await finish(false);
  return false;
}

export async function drainTextingEmails(deps: StudioWelcomeDeps, input: { studioId: string | null; reminders: ReadonlyArray<"CA" | "US"> }): Promise<{ sent: number; ok: boolean }> {
  let sent = 0;
  let ok = true;
  for (let n = 0; n < MAX_PER_RUN; n++) {
    const { data, error } = await deps.rpc("claim_studio_texting_email", { p_studio: input.studioId, p_reminders: input.reminders });
    if (error) {
      mark("claim_failed");
      return { sent, ok: false };
    }
    if (!data) break;
    try {
      if (await send(data as Claim, deps)) sent++;
      else ok = false;
    } catch {
      mark("send_unconfirmed");
      ok = false;
    }
  }
  return { sent, ok };
}

// Constraint: runs after texting itself is settled and never throws, so a failed email never holds texting back.
export async function sendTextingEmails(input: { studioId: string | null; reminders: ReadonlyArray<"CA" | "US"> }): Promise<{ sent: number; ok: boolean }> {
  try {
    return await drainTextingEmails(studioWelcomeDeps(createAdminClient(), getRequiredAppOrigin()), input);
  } catch {
    mark("drain_failed");
    return { sent: 0, ok: false };
  }
}
