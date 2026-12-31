import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { isE2eFakeResendEnabled, isHarnessRecipient, type MinimalEmailTransport } from "@/lib/email/e2e-fake-resend";
import { CANONICAL_HOST } from "@/lib/marketing/content";
import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";
import { parsePlanKey, subscriptionTestInboxAllowed } from "@/lib/subscriptions/plans";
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

export const WELCOME_PRODUCTION_ORIGIN: string = CANONICAL_HOST;
// Constraint: 0475's claim holds a row this long. The server role may not read the queue, only the note of a try.
export const WELCOME_LEASE_MINUTES = 10;
// Constraint: 0141 accepts no new note this long after a try that has not answered.
export const WELCOME_NOTE_MINUTES = 15;
const TEST_INBOX_DOMAIN = "resend.dev";
const HARNESS_DOMAIN = "harness.local";

export function welcomeRecipientAllowed(origin: string | null | undefined, address: string | null | undefined): boolean {
  if (typeof address !== "string" || !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(address)) return false;
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  if (domain === HARNESS_DOMAIN) return false;
  if (typeof origin === "string" && origin.replace(/\/+$/, "") === WELCOME_PRODUCTION_ORIGIN) return true;
  return domain === TEST_INBOX_DOMAIN;
}

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
export type StudioWelcomeDeps = {
  rpc: Rpc;
  transport: MinimalEmailTransport | null;
  origin: string;
  testInbox?: string;
  fake?: boolean;
};

function mark(code: string): void {
  console.error(`studio_welcome_email:${code}`);
}

type WelcomeMessage = { from: string; to: string; subject: string; html: string; text: string };

function frozenMessage(data: unknown): WelcomeMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  const fields = ["from", "to", "subject", "html", "text"] as const;
  if (!fields.every((k) => typeof d[k] === "string" && (d[k] as string).length > 0)) return null;
  return { from: d.from as string, to: d.to as string, subject: d.subject as string, html: d.html as string, text: d.text as string };
}

// Security: the one inbox of the subscription test; never on the live site.
function isTestInbox(deps: StudioWelcomeDeps, address: string): boolean {
  return deps.origin.replace(/\/+$/, "") !== WELCOME_PRODUCTION_ORIGIN && deps.testInbox?.trim().toLowerCase() === address.toLowerCase() &&
    subscriptionTestInboxAllowed(process.env, address);
}

export function recipientAllowed(deps: StudioWelcomeDeps, address: string): boolean {
  if (isTestInbox(deps, address)) return true;
  return welcomeRecipientAllowed(deps.origin, address) || Boolean(deps.fake && isHarnessRecipient(address));
}

type WelcomeNote = { welcome_email_status: string; welcome_email_last_attempted_at: string | null };

function noteYoungerThan(minutes: number, attemptedAt: string, now: number): boolean {
  return !(now - Date.parse(attemptedAt) >= minutes * 60_000);
}

export function welcomeMayStillBeHeld(note: WelcomeNote | null, now: number): boolean {
  const at = note?.welcome_email_last_attempted_at;
  if (!note || !at) return false;
  if (note.welcome_email_status === "not_sent") return noteYoungerThan(WELCOME_LEASE_MINUTES, at, now);
  return note.welcome_email_status === "sending" && noteYoungerThan(WELCOME_NOTE_MINUTES + WELCOME_LEASE_MINUTES, at, now);
}

export function welcomeTryUnanswered(status: string, attemptedAt: string | null, now: number): boolean {
  return status === "sending" && !(attemptedAt && noteYoungerThan(WELCOME_NOTE_MINUTES, attemptedAt, now));
}

async function writeNote(deps: StudioWelcomeDeps, fn: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    const { data, error } = await deps.rpc(fn, args);
    if (!error) return data;
  } catch {
  }
  mark("note_failed");
  return null;
}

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
  // Constraint: the email never waits for its note, and a note that fails never stops it.
  const note = writeNote(deps, "claim_welcome_email_attempt", { p_studio_id: claim.studio });
  const result = await sendHeldWelcome(claim, deps);
  const attempt = await note;
  if (attempt) {
    await writeNote(deps, "record_welcome_email_result", {
      p_studio_id: claim.studio,
      p_attempt_id: attempt,
      p_status: result === "sent" ? "sent" : "not_sent",
    });
  }
  return result;
}

async function sendHeldWelcome(claim: StudioWelcomeClaim, deps: StudioWelcomeDeps): Promise<StudioWelcomeResult> {
  const finish = async (sent: boolean) => {
    try {
      const { data, error } = await deps.rpc("finish_studio_welcome_email", {
        p_studio: claim.studio,
        p_lease: claim.lease,
        p_sent: sent,
      });
      return !error && data === true;
    } catch {
      return false;
    }
  };
  if (!claim.recipient) {
    mark("no_recipient");
    await finish(false);
    return "retry";
  }
  if (!recipientAllowed(deps, claim.recipient)) {
    mark("recipient_refused");
    return "refused";
  }
  if (!deps.transport) {
    return "not_configured";
  }
  const studio = claim.studio_name?.trim().toLowerCase();
  const placeholder = claim.source === "paid" && !claim.invited &&
    [claim.owner_name, claim.recipient.split("@")[0]].some(value => {
      const starter = value?.trim().replace(/\s+/g, " ");
      return !!starter && (studio === (starter.slice(0, 89) + "'s studio").toLowerCase() ||
        studio === (starter.slice(0, 85) + "'s new studio").toLowerCase());
    });
  const mail = buildStudioWelcomeEmail({
    studioId: claim.studio,
    studioName: placeholder ? "" : claim.studio_name ?? "",
    ownerName: placeholder ? null : claim.owner_name,
    plan: parsePlanKey(claim.plan),
    invited: claim.invited,
    paid: claim.source === "paid",
    origin: deps.origin,
  });
  let message: WelcomeMessage | null = null;
  try {
    const { data, error } = await deps.rpc("freeze_studio_welcome_email", {
      p_studio: claim.studio,
      p_lease: claim.lease,
      p_payload: { from: FROM_ADDRESS, to: claim.recipient, subject: (isTestInbox(deps, claim.recipient) ? "[Test] " : "") + mail.subject, html: mail.html, text: mail.text },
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

export function studioWelcomeDeps(
  admin: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> },
  origin: string,
): StudioWelcomeDeps {
  return { rpc: (fn, args) => admin.rpc(fn, args), transport: getResendTransport(), origin, testInbox: process.env.HONE_BILLING_TEST_RECIPIENT, fake: isE2eFakeResendEnabled() };
}

export async function drainStudioWelcomes(deps: StudioWelcomeDeps, max = 10): Promise<number> {
  let sent = 0;
  for (let n = 0; n < max; n++) {
    const result = await deliverStudioWelcome(null, deps);
    if (result === "sent") sent++;
    if (result !== "sent" && result !== "retry" && result !== "refused") break;
  }
  return sent;
}
