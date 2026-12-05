// ===========================================================================
// HON-84: WHICH operator inbox each alert intent goes to
// ===========================================================================
//
// One table, one list per intent, from SERVER configuration only. An intent never falls back to another list: an unset list is
// "not configured", never "send it to whoever else is configured", because the two lists are different audiences.
//
//   leads  LEAD_ALERT_RECIPIENTS  new demo requests and early-access signups (lib/platform-leads/alert-config.ts, unchanged:
//                                 FAIL-CLOSED, one bad entry refuses the whole list, because its alert is durable and visible
//                                 as blocked on the admin lead page)
//   ops    OPS_ALERT_EMAILS       critical ops alerts and provisioning failures. LENIENT: a bad entry is dropped and counted,
//                                 the valid ones still receive. A critical alert has no other notification path, so one typo
//                                 must not silence it. (Before HON-84 the raw list went to the provider as-is, where one bad
//                                 entry refused the whole send.)
//
//   signups SIGNUP_ALERT_RECIPIENTS  (HON-84, 5 Dec) the ONE internal email per new studio: owner_verified (an invited owner's
//                                 account becomes active) and paid_studio_created (#1878's paid signup creates its studio).
//                                 FAIL-CLOSED like the lead list (lib/platform-leads/alert-config.ts), capped at
//                                 MAX_SIGNUP_ALERT_RECIPIENTS. Both intents share this list AND one per-studio record (0413,
//                                 lib/platform-alerts/signup-alert.ts), so whichever path claims a studio first is its only
//                                 signup email, counted by recipient address: no other intent reads this list, and neither
//                                 signup intent reads another.
//
// subscription_attention has no producer until HON-70 ships it, so it is deliberately UNROUTED: resolving it answers
// intent_not_routed, whatever is configured.
//
// What never decides a recipient: a form value, the request, the database or an account.
//
// Pure: no I/O, no process.env read here (callers pass the env), and no import of lib/ops/alerts.ts (alert-email.ts imports this,
// and an alert writer reached from here could recurse).
// ===========================================================================

import { isPlainAddress, resolveLeadAlertRecipients, resolveStrictRecipientList } from "@/lib/platform-leads/alert-config";

export const OPS_ALERT_EMAILS_ENV = "OPS_ALERT_EMAILS";
export const MAX_OPS_ALERT_RECIPIENTS = 10;
export const SIGNUP_ALERT_RECIPIENTS_ENV = "SIGNUP_ALERT_RECIPIENTS";
export const MAX_SIGNUP_ALERT_RECIPIENTS = 5;

export const OPERATOR_ALERT_INTENTS = [
  "new_lead",
  "owner_verified",
  "paid_studio_created",
  "provisioning_failed",
  "subscription_attention",
  "ops_critical",
] as const;

export type OperatorAlertIntent = (typeof OPERATOR_ALERT_INTENTS)[number];
export type OperatorAlertList = "leads" | "ops" | "signups";

export type OperatorAlertRouteSpec = { list: OperatorAlertList } | { list: null; awaiting: "HON-70" };

export const OPERATOR_ALERT_ROUTES: Readonly<Record<OperatorAlertIntent, OperatorAlertRouteSpec>> = {
  new_lead: { list: "leads" },
  owner_verified: { list: "signups" },
  paid_studio_created: { list: "signups" },
  provisioning_failed: { list: "ops" },
  subscription_attention: { list: null, awaiting: "HON-70" },
  ops_critical: { list: "ops" },
};

export type OperatorAlertRouteBlock = "recipient_not_configured" | "recipient_not_allowlisted" | "intent_not_routed";

export type OperatorAlertRoute =
  | { ok: true; list: OperatorAlertList; recipients: readonly string[]; dropped: number }
  | { ok: false; code: OperatorAlertRouteBlock };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The ops list: trimmed, lower-cased, de-duplicated, invalid entries dropped, capped at MAX_OPS_ALERT_RECIPIENTS (the first ones
 * kept). `dropped` counts every entry not kept (invalid, empty or over the cap); a duplicate is not a drop.
 */
export function resolveOpsAlertRecipients(raw: string | undefined): { recipients: string[]; dropped: number } {
  if (!raw || raw.trim().length === 0) return { recipients: [], dropped: 0 };
  const kept: string[] = [];
  let dropped = 0;
  for (const piece of raw.split(",")) {
    const address = piece.trim().toLowerCase();
    if (!isPlainAddress(address)) {
      dropped += 1;
      continue;
    }
    if (kept.includes(address)) continue;
    if (kept.length >= MAX_OPS_ALERT_RECIPIENTS) {
      dropped += 1;
      continue;
    }
    kept.push(address);
  }
  return { recipients: kept, dropped };
}

export function resolveOperatorAlertRoute(intent: OperatorAlertIntent, env: Env): OperatorAlertRoute {
  const spec = OPERATOR_ALERT_ROUTES[intent];
  if (spec.list === null) return { ok: false, code: "intent_not_routed" };
  if (spec.list === "signups") {
    const signups = resolveStrictRecipientList(env[SIGNUP_ALERT_RECIPIENTS_ENV], MAX_SIGNUP_ALERT_RECIPIENTS);
    return signups.ok ? { ok: true, list: "signups", recipients: signups.recipients, dropped: 0 } : { ok: false, code: signups.code };
  }
  if (spec.list === "leads") {
    const leads = resolveLeadAlertRecipients(env);
    return leads.ok ? { ok: true, list: "leads", recipients: leads.recipients, dropped: 0 } : { ok: false, code: leads.code };
  }
  const raw = env[OPS_ALERT_EMAILS_ENV];
  if (!raw || raw.trim().length === 0) return { ok: false, code: "recipient_not_configured" };
  const ops = resolveOpsAlertRecipients(raw);
  if (ops.recipients.length === 0) return { ok: false, code: "recipient_not_allowlisted" };
  return { ok: true, list: "ops", recipients: ops.recipients, dropped: ops.dropped };
}
