import "server-only";
import { businessFormConfigured } from "./customer-profile";
import { pickerProviderKind, pickerWebhookUrls } from "./sender-picker";
import type { SetupPath } from "./setup-consent";
import { studioMaySetUpTexts, type SetupStudio } from "./studio-allowlist";
import { pickerVerificationProvider } from "./test-phone-verification";
import { tollFreeFormConfigured } from "./toll-free-verification";
import type { TwilioAccount } from "./twilio-account";

// Security: Synthetic inquiry identifiers must never reach the live compliance embed.
export function verificationEnv(kind: "live" | "fake" | null): Readonly<Record<string, string | undefined>> {
  if (kind === "fake" && process.env.KAPPA_OWNER_ACCEPTANCE === "true") {
    return {
      TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: "verification@example.test",
      TWILIO_US_PRIMARY_PROFILE_SID: "BU" + "0".repeat(32),
    };
  }
  return process.env;
}

// Constraint: the same checks the setup actions refuse on, so no offered number choice can dead-end.
export function ownNumberSetupOpen(studio: SetupStudio, path: Exclude<SetupPath, "shared">, account: TwilioAccount | null): boolean {
  const kind = pickerProviderKind(process.env, account);
  if (!kind || !pickerWebhookUrls(process.env) || !studioMaySetUpTexts(studio)) return false;
  return path === "toll_free" ? tollFreeFormOpen() : pickerVerificationProvider(kind, account) !== null;
}

export function tollFreeFormOpen(): boolean {
  const kind = pickerProviderKind(process.env, "us");
  return kind !== null && tollFreeFormConfigured(verificationEnv(kind));
}

export function businessFormOpen(): boolean {
  const kind = pickerProviderKind(process.env, "us");
  return kind !== null && businessFormConfigured(verificationEnv(kind));
}
