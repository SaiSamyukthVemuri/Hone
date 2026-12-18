export const LEAD_ALERT_RECIPIENTS_ENV = "LEAD_ALERT_RECIPIENTS";
export const MAX_LEAD_ALERT_RECIPIENTS = 5;

export type LeadAlertRecipientBlock =
  | "recipient_not_configured"
  | "recipient_not_allowlisted";

export type LeadAlertRecipients =
  | { ok: true; recipients: readonly string[] }
  | { ok: false; code: LeadAlertRecipientBlock };

type Env = Readonly<Record<string, string | undefined>>;

const SINGLE_ADDRESS =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const MAX_ADDRESS_LENGTH = 254;

export function isPlainAddress(address: string): boolean {
  return address.length > 0 && address.length <= MAX_ADDRESS_LENGTH && SINGLE_ADDRESS.test(address);
}

export function resolveLeadAlertRecipients(env: Env = process.env): LeadAlertRecipients {
  const raw = env[LEAD_ALERT_RECIPIENTS_ENV] ?? "";
  if (raw.trim().length === 0) return { ok: false, code: "recipient_not_configured" };
  const seen = new Set<string>();
  for (const piece of raw.split(",")) {
    const address = piece.trim().toLowerCase();
    if (!isPlainAddress(address)) {
      return { ok: false, code: "recipient_not_allowlisted" };
    }
    seen.add(address);
  }
  if (seen.size > MAX_LEAD_ALERT_RECIPIENTS) return { ok: false, code: "recipient_not_allowlisted" };
  return { ok: true, recipients: [...seen] };
}

export function maskRecipient(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "•••";
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${local.slice(0, 1)}•••@${host.slice(0, 1)}•••${tld}`;
}
