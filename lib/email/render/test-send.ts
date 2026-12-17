import { CANONICAL_HOST } from "@/lib/marketing/content";
import { isSafeReplyToAddress } from "@/lib/email/studio-identity";

export type EmailTestMode =
  | { kind: "allowlist"; recipients: ReadonlyArray<string> }
  | { kind: "capture"; recipients: ReadonlyArray<string> }
  | { kind: "off"; reason: "production" | "not_configured" };

export function emailTestMode(origin: string | null, env: Record<string, string | undefined>): EmailTestMode {
  if (origin === CANONICAL_HOST) return { kind: "off", reason: "production" };
  const recipients = (env.HONE_EMAIL_TEST_RECIPIENTS ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter((r) => isSafeReplyToAddress(r));
  if (recipients.length === 0) return { kind: "off", reason: "not_configured" };
  const unique = [...new Set(recipients)];
  return env.KAPPA_OWNER_ACCEPTANCE === "true" ? { kind: "capture", recipients: unique } : { kind: "allowlist", recipients: unique };
}

export function maskRecipient(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${address[0]}***${address.slice(at)}`;
}

export function qaSamplesEnabled(origin: string | null, env: Record<string, string | undefined>): boolean {
  return origin !== CANONICAL_HOST && env.KAPPA_OWNER_ACCEPTANCE === "true";
}
