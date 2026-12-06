import os from "node:os";
import path from "node:path";

export const E2E_TWILIO_EGRESS_FAKE = path.join(__dirname, "twilio-egress-fake.cjs");

export const TWILIO_FAKE_AMBIGUOUS_503_LAST4 = "0153";
export const TWILIO_FAKE_ACCEPT_LAST4 = "0150";

export function twilioEgressLogPath(worktree: string, port: number | string): string {
  return path.join(os.tmpdir(), "hone-e2e-twilio-egress", `${path.basename(worktree)}-${port}.jsonl`);
}

export function withTwilioEgressFake(existing: string | undefined): string {
  const current = (existing ?? "").trim();
  if (current.includes(E2E_TWILIO_EGRESS_FAKE)) return current;
  const target = /[\s"\\]/.test(E2E_TWILIO_EGRESS_FAKE)
    ? `"${E2E_TWILIO_EGRESS_FAKE.replace(/(["\\])/g, "\\$1")}"`
    : E2E_TWILIO_EGRESS_FAKE;
  return [current, `--import ${target}`].filter(Boolean).join(" ");
}
