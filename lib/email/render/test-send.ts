import { CANONICAL_HOST } from "@/lib/marketing/content";
import { isSafeReplyToAddress } from "@/lib/email/studio-identity";

export type EmailTestMode =
  | { kind: "allowlist"; recipients: ReadonlyArray<string> }
  | { kind: "off"; reason: "production" | "not_configured" };

export function emailTestMode(origin: string | null, env: Record<string, string | undefined>): EmailTestMode {
  if (origin === CANONICAL_HOST) return { kind: "off", reason: "production" };
  const recipients = (env.HONE_EMAIL_TEST_RECIPIENTS ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter((r) => isSafeReplyToAddress(r));
  return recipients.length > 0 ? { kind: "allowlist", recipients: [...new Set(recipients)] } : { kind: "off", reason: "not_configured" };
}

export function maskRecipient(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${address[0]}***${address.slice(at)}`;
}
