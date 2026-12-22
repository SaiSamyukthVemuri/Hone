import { resolveOperatorAlertRoute, type OperatorAlertRouteBlock } from "@/lib/platform-alerts/routing";
import {
  OPS_ALERT_EMAIL_RETRY,
  TERMINAL_PROVIDER_REFUSALS,
  outcomeFromProviderResult,
  sendWithBoundedRetry,
  type BoundedSendResult,
  type RetryPolicy,
} from "@/lib/platform-alerts/retry";

export type SignupAlertClaim = { studioId: string; attemptId: string; deliveryKey: string };
export type SignupAlertResult = "sent" | "unconfirmed" | "failed" | "pending";

export type SignupAlertStore = {
  claimForOwner(userId: string): Promise<SignupAlertClaim[]>;
  claimForStudio(studioId: string): Promise<SignupAlertClaim | null>;
  claimDue(limit: number): Promise<SignupAlertClaim[]>;
  finish(claim: SignupAlertClaim, result: SignupAlertResult): Promise<void>;
};

export type SignupAlertMessage = { subject: string; text: string; html?: string };

type SignupAlertTransport = {
  emails: {
    send: (
      payload: { from: string; to: string[]; subject: string; text: string; html?: string },
      options?: { idempotencyKey?: string },
    ) => Promise<{ data?: { id?: string } | null; error: { name?: string; statusCode?: number | null } | null } | null | undefined>;
  };
};

export type SignupAlertDeps = {
  store: SignupAlertStore;
  transport: SignupAlertTransport | null;
  env: Readonly<Record<string, string | undefined>>;
  from: string;
  retry?: RetryPolicy;
  contentFor?: (studioId: string) => Promise<SignupAlertMessage | null>;
};

export type SignupAlertSkip = OperatorAlertRouteBlock | "no_transport" | "store_unavailable";
export type SignupAlertSummary = { claimed: number; sent: number; skipped?: SignupAlertSkip; stoppedAtDeadline?: true };

export const CRON_DEADLINE_MARGIN_MS = 10_000;

export const SIGNUP_SWEEP_SEND_MARGIN_MS = 1_000;

export type SignupSweepOptions = {
  deadlineMs?: number;
  now?: () => number;
};

export function signupAlertIdempotencyKey(deliveryKey: string): string {
  return `hone-studio-signup-${deliveryKey}`;
}

const PRODUCTION_HOSTS = new Set(["hone.care", "www.hone.care"]);
const PRODUCTION_ADMIN_STUDIOS_URL = "https://hone.care/admin/studios";

function deployment(env: SignupAlertDeps["env"]): { nonProduction: boolean; host: string | null; adminStudiosUrl: string } {
  const raw = env.NEXT_PUBLIC_APP_ORIGIN?.trim();
  let origin: URL | null = null;
  if (raw) {
    try {
      origin = new URL(raw);
    } catch {
      origin = null;
    }
  }
  const nonProduction = origin !== null && !PRODUCTION_HOSTS.has(origin.hostname);
  return {
    nonProduction,
    host: origin?.hostname ?? null,
    adminStudiosUrl: nonProduction && origin ? `${origin.origin}/admin/studios` : PRODUCTION_ADMIN_STUDIOS_URL,
  };
}

export function renderOwnerActivationAlert(env: SignupAlertDeps["env"]): SignupAlertMessage {
  const d = deployment(env);
  const text = [
    ...(d.nonProduction ? [`STAGING / TEST ALERT: this came from a non-production Hone deployment (${d.host}), not from hone.care.`, ""] : []),
    "A new studio owner signed in and their Hone account is now active.",
    "",
    "This email names no studio, owner or client. See the newest studios in Admin, Studios (sign-in required):",
    d.adminStudiosUrl,
  ].join("\n");
  return { subject: d.nonProduction ? "[Hone STAGING TEST] New studio owner activated" : "[Hone] New studio owner activated", text };
}

function resultFor(outcome: BoundedSendResult): SignupAlertResult {
  if (outcome.status === "accepted") return "sent";
  if (outcome.status === "may_have_been_sent") return "unconfirmed";
  return outcome.code !== null && TERMINAL_PROVIDER_REFUSALS.has(outcome.code) ? "failed" : "pending";
}

type Ready = { ok: true; recipients: readonly string[]; transport: SignupAlertTransport } | { ok: false; skipped: SignupAlertSkip };

function ready(intent: "owner_verified" | "paid_studio_created", deps: SignupAlertDeps): Ready {
  const route = resolveOperatorAlertRoute(intent, deps.env);
  if (!route.ok) return { ok: false, skipped: route.code };
  if (!deps.transport) return { ok: false, skipped: "no_transport" };
  return { ok: true, recipients: route.recipients, transport: deps.transport };
}

async function sendOne(
  claim: SignupAlertClaim,
  render: () => SignupAlertMessage,
  r: Extract<Ready, { ok: true }>,
  deps: SignupAlertDeps,
): Promise<boolean> {
  let result: SignupAlertResult = "pending";
  try {
    const message = render();
    const payload = { from: deps.from, to: [...r.recipients], subject: message.subject, text: message.text, ...(message.html ? { html: message.html } : {}) };
    const idempotencyKey = signupAlertIdempotencyKey(claim.deliveryKey);
    const outcome = await sendWithBoundedRetry(
      async () => outcomeFromProviderResult(await r.transport.emails.send(payload, { idempotencyKey })),
      deps.retry ?? OPS_ALERT_EMAIL_RETRY,
    );
    result = resultFor(outcome);
    if (result !== "sent") {
      console.warn(JSON.stringify({ event: "signup_alert_not_sent", result, attempts: outcome.attempts, timestamp: new Date().toISOString() }));
    }
  } catch {
    result = "pending";
  }
  try {
    await deps.store.finish(claim, result);
  } catch {
  }
  return result === "sent";
}

async function sendClaims(claims: SignupAlertClaim[], r: Extract<Ready, { ok: true }>, deps: SignupAlertDeps): Promise<number> {
  let sent = 0;
  for (const claim of claims) {
    let content: SignupAlertMessage | null = null;
    if (deps.contentFor) {
      try {
        content = await deps.contentFor(claim.studioId);
      } catch {
        try {
          await deps.store.finish(claim, "pending");
        } catch {
        }
        continue;
      }
    }
    const message = content;
    if (await sendOne(claim, message ? () => message : () => renderOwnerActivationAlert(deps.env), r, deps)) sent += 1;
  }
  return sent;
}

export async function deliverOwnerSignupAlerts(userId: string, deps: SignupAlertDeps): Promise<SignupAlertSummary> {
  const r = ready("owner_verified", deps);
  if (!r.ok) return { claimed: 0, sent: 0, skipped: r.skipped };
  let claims: SignupAlertClaim[];
  try {
    claims = await deps.store.claimForOwner(userId);
  } catch {
    return { claimed: 0, sent: 0, skipped: "store_unavailable" };
  }
  return { claimed: claims.length, sent: await sendClaims(claims, r, deps) };
}

export async function sweepSignupAlerts(
  deps: SignupAlertDeps,
  limit: number,
  options: SignupSweepOptions = {},
): Promise<SignupAlertSummary> {
  const r = ready("owner_verified", deps);
  if (!r.ok) return { claimed: 0, sent: 0, skipped: r.skipped };
  const now = options.now ?? Date.now;
  const worstSendMs = (deps.retry ?? OPS_ALERT_EMAIL_RETRY).budgetMs + SIGNUP_SWEEP_SEND_MARGIN_MS;
  const outOfTime = () => options.deadlineMs !== undefined && now() + worstSendMs > options.deadlineMs;
  const seen = new Set<string>();
  let claimed = 0;
  let sent = 0;
  while (claimed < limit) {
    if (outOfTime()) return { claimed, sent, stoppedAtDeadline: true };
    let batch: SignupAlertClaim[];
    try {
      batch = await deps.store.claimDue(1);
    } catch {
      return { claimed, sent, skipped: "store_unavailable" };
    }
    let released = false;
    let stoppedAtDeadline = false;
    // Constraint: claim_due_signup_alerts(1) can claim more than one row, and a claimed row that is neither sent nor released is lost.
    for (const claim of batch) {
      const late = outOfTime();
      if (claimed < limit && !seen.has(claim.studioId) && !late) {
        seen.add(claim.studioId);
        claimed += 1;
        sent += await sendClaims([claim], r, deps);
        continue;
      }
      released = true;
      stoppedAtDeadline ||= late;
      try {
        await deps.store.finish(claim, "pending");
      } catch {
      }
    }
    if (stoppedAtDeadline) return { claimed, sent, stoppedAtDeadline: true };
    if (released || batch.length === 0) break;
  }
  return { claimed, sent };
}

export async function deliverStudioSignupAlert(
  studioId: string,
  deps: SignupAlertDeps,
  render: () => SignupAlertMessage = () => renderOwnerActivationAlert(deps.env),
): Promise<SignupAlertSummary> {
  const r = ready("paid_studio_created", deps);
  if (!r.ok) return { claimed: 0, sent: 0, skipped: r.skipped };
  let claim: SignupAlertClaim | null;
  try {
    claim = await deps.store.claimForStudio(studioId);
  } catch {
    return { claimed: 0, sent: 0, skipped: "store_unavailable" };
  }
  if (!claim) return { claimed: 0, sent: 0 };
  return { claimed: 1, sent: (await sendOne(claim, render, r, deps)) ? 1 : 0 };
}
