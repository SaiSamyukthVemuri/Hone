// ===========================================================================
// HON-84 (5 Dec): EXACTLY ONE internal signup email per new studio
// ===========================================================================
//
// Two paths announce a new studio, and both claim ONE per-studio record (0413, public.studio_signup_alerts):
//
//   activation  an invited owner (Admin -> New studio) signs in and their owner membership becomes active. The acceptance
//               action and the sign-in callback drain deliverOwnerSignupAlerts for that signed-in account
//               (intent owner_verified).
//   paid        #1878's paid signup creates the studio and its active owner in one transaction; its webhook drains
//               deliverStudioSignupAlert for that studio with its own "Paid Hone studio created" content
//               (intent paid_studio_created).
//
// Both intents route to the SAME fail-closed list (SIGNUP_ALERT_RECIPIENTS, lib/platform-alerts/routing.ts), and the record
// hands each studio's alert to ONE claimer across both paths. So a studio produces one signup email to each address on that
// list, whichever path claims it first, however often either path runs: repeat sign-ins, retried requests, Stripe replays and
// concurrent drains claim nothing.
//
// * ROUTE FIRST: with the list unset or malformed, or no transport, nothing is claimed; the alert stays owed.
// * ONE KEY per studio: the record's random delivery_key (never a studio or user id, #828 G-24), the same bytes on every attempt,
//   through the bounded in-call retry (retry.ts).
// * OUTCOME: accepted -> sent; may have been accepted -> unconfirmed (final, so never twice); a refusal the same request would
//   meet again -> failed; any other refusal -> pending (owed again, sent at the next drain).
// * CONTENT (activation): a generic notice and the Admin studio LIST. No studio name (on a solo practice it is often the owner's
//   own name; G-24's remedy is "a generic link and non-record text"), no owner address, no client data, no record id.
// * NEVER THROWS.
//
// Pure apart from what the caller passes in: the environment is a parameter, and there is no I/O of its own (signup-alert-server.ts wires it).
// ===========================================================================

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
  /** Activation path: every owed alert of the studios this account is an active owner of. */
  claimForOwner(userId: string): Promise<SignupAlertClaim[]>;
  /** Paid path: this studio's owed alert, or null when it is already claimed, sent or not owed. */
  claimForStudio(studioId: string): Promise<SignupAlertClaim | null>;
  /** Recovery sweep: up to `limit` owed alerts of any studio (Codex P2 on #1955: an owed alert must not stay owed forever). */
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
  /**
   * #1878: the paid content for a studio created by a paid signup, or null for any other studio. Lets the activation path and the
   * sweep announce a paid studio with the same "Paid Hone studio created" wording (and bytes) the paid path uses. A failed read
   * sends nothing and leaves the studio owed, so a paid studio is never announced with the activation wording.
   */
  contentFor?: (studioId: string) => Promise<SignupAlertMessage | null>;
};

export type SignupAlertSkip = OperatorAlertRouteBlock | "no_transport" | "store_unavailable";
export type SignupAlertSummary = { claimed: number; sent: number; skipped?: SignupAlertSkip; stoppedAtDeadline?: true };

/** Kept free at the end of a cron run for its response, so the signup sweep never runs into the platform's hard stop. */
export const CRON_DEADLINE_MARGIN_MS = 10_000;

/** Room the sweep keeps per send on top of the retry budget: the claim and the result write around it. */
export const SIGNUP_SWEEP_SEND_MARGIN_MS = 1_000;

export type SignupSweepOptions = {
  /** Epoch ms by which the sweep must have finished (the cron route's own limit, minus a margin). Absent: no time bound. */
  deadlineMs?: number;
  now?: () => number;
};

export function signupAlertIdempotencyKey(deliveryKey: string): string {
  return `hone-studio-signup-${deliveryKey}`;
}

const PRODUCTION_HOSTS = new Set(["hone.care", "www.hone.care"]);
const PRODUCTION_ADMIN_STUDIOS_URL = "https://hone.care/admin/studios";

/** The configured origin decides the label and the link (the same rule as the critical ops email's alertDeployment). */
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
    // One object, so the same bytes, on every attempt, under the record's one key.
    const payload = { from: deps.from, to: [...r.recipients], subject: message.subject, text: message.text, ...(message.html ? { html: message.html } : {}) };
    const idempotencyKey = signupAlertIdempotencyKey(claim.deliveryKey);
    const outcome = await sendWithBoundedRetry(
      async () => outcomeFromProviderResult(await r.transport.emails.send(payload, { idempotencyKey })),
      deps.retry ?? OPS_ALERT_EMAIL_RETRY,
    );
    result = resultFor(outcome);
    if (result !== "sent") {
      // Fixed fields only: never an address, a key or a record id.
      console.warn(JSON.stringify({ event: "signup_alert_not_sent", result, attempts: outcome.attempts, timestamp: new Date().toISOString() }));
    }
  } catch {
    result = "pending";
  }
  try {
    await deps.store.finish(claim, result);
  } catch {
    // A 'sending' row left behind is re-claimable after 15 minutes under the same key.
  }
  return result === "sent";
}

/** Activation path: send the owed signup alert of every studio this signed-in account is an active owner of. Never throws. */
/** Send each claim with its studio's content: the paid wording for a paid signup's studio, otherwise the activation wording. */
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
          // A 'sending' row left behind is re-claimable after 15 minutes under the same key.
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

/**
 * Recovery sweep (the daily /api/cron/lead-alerts run): send every owed signup alert it can claim, up to `limit`. This sends an
 * alert left owed at activation (rate limited, list not yet configured, store unreachable). Same route, key and outcome rules
 * as the other paths, and the same per-studio record, so it can never add a second email for a studio. Never throws.
 */
//
// TIME-BOUNDED (Codex P2 on #1955): after an outage the owed backlog, at up to one retry budget per send, could outrun the cron's
// execution limit. So it claims ONE row at a time, and before each claim checks that a whole send's worst case (the retry budget
// plus SIGNUP_SWEEP_SEND_MARGIN_MS) still fits before `deadlineMs`. When it does not, it stops: nothing is claimed that cannot
// be sent, and the rest stays owed for the next run. A studio handed back in the same run (refused, owed again) is released
// and ends the run, so a failing provider never makes it loop.
export async function sweepSignupAlerts(
  deps: SignupAlertDeps,
  limit: number,
  options: SignupSweepOptions = {},
): Promise<SignupAlertSummary> {
  const r = ready("owner_verified", deps);
  if (!r.ok) return { claimed: 0, sent: 0, skipped: r.skipped };
  const now = options.now ?? Date.now;
  const worstSendMs = (deps.retry ?? OPS_ALERT_EMAIL_RETRY).budgetMs + SIGNUP_SWEEP_SEND_MARGIN_MS;
  const seen = new Set<string>();
  let claimed = 0;
  let sent = 0;
  while (claimed < limit) {
    if (options.deadlineMs !== undefined && now() + worstSendMs > options.deadlineMs) {
      return { claimed, sent, stoppedAtDeadline: true };
    }
    let batch: SignupAlertClaim[];
    try {
      batch = await deps.store.claimDue(1);
    } catch {
      return { claimed, sent, skipped: "store_unavailable" };
    }
    const claim = batch[0];
    if (!claim) break;
    if (seen.has(claim.studioId)) {
      try {
        await deps.store.finish(claim, "pending");
      } catch {
        // A 'sending' row left behind is re-claimable after 15 minutes under the same key.
      }
      break;
    }
    seen.add(claim.studioId);
    claimed += 1;
    sent += await sendClaims([claim], r, deps);
  }
  return { claimed, sent };
}

/**
 * Paid path (#1878): send this studio's owed signup alert, with the caller's content (default: the activation wording).
 * Never throws.
 */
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
