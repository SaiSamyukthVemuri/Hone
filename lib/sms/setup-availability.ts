import "server-only";
import { businessFormConfigured } from "./customer-profile";
import { pickerProviderKind, pickerWebhookUrls } from "./sender-picker";
import type { SetupPath } from "./setup-consent";
import { studioMaySetUpOwnNumber } from "./studio-allowlist";
import { pickerVerificationProvider } from "./test-phone-verification";
import { tollFreeFormConfigured } from "./toll-free-verification";

// Security: Synthetic inquiry identifiers must never reach the live compliance embed.
export function verificationEnv(kind: "live" | "fake" | null): Readonly<Record<string, string | undefined>> {
  if (kind === "fake" && process.env.KAPPA_OWNER_ACCEPTANCE === "true") {
    return {
      HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL: "verification@example.test",
      HONE_TWILIO_PRIMARY_PROFILE_SID: "BU" + "0".repeat(32),
    };
  }
  return process.env;
}

// Constraint: the same checks the setup actions refuse on, so no offered number choice can dead-end.
export function ownNumberSetupOpen(studioId: string, path: Exclude<SetupPath, "shared">): boolean {
  const kind = pickerProviderKind(process.env);
  if (!kind || !pickerWebhookUrls(process.env) || !studioMaySetUpOwnNumber(studioId)) return false;
  return path === "toll_free" ? tollFreeFormOpen() : pickerVerificationProvider(kind) !== null;
}

export function tollFreeFormOpen(): boolean {
  const kind = pickerProviderKind(process.env);
  return kind !== null && tollFreeFormConfigured(verificationEnv(kind));
}

export function businessFormOpen(): boolean {
  const kind = pickerProviderKind(process.env);
  return kind !== null && businessFormConfigured(verificationEnv(kind));
}
