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
