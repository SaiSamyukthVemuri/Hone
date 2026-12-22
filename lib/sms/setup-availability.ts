import "server-only";
import { businessFormConfigured } from "./customer-profile";
import { pickerProviderKind, pickerWebhookUrls } from "./sender-picker";
import type { SetupPath } from "./setup-consent";
import { studioMaySetUpOwnNumber } from "./studio-allowlist";
import { pickerVerificationProvider } from "./test-phone-verification";
import { tollFreeFormConfigured } from "./toll-free-verification";

// Constraint: the same checks the setup actions refuse on, so no offered number choice can dead-end.
export function ownNumberSetupOpen(studioId: string, path: Exclude<SetupPath, "shared">): boolean {
  const kind = pickerProviderKind(process.env);
  if (!kind || !pickerWebhookUrls(process.env) || !studioMaySetUpOwnNumber(studioId)) return false;
  return path === "toll_free" ? tollFreeFormOpen() : pickerVerificationProvider(kind) !== null;
}

export function tollFreeFormOpen(): boolean {
  const kind = pickerProviderKind(process.env);
  return kind !== null && tollFreeFormConfigured(process.env);
}

export function businessFormOpen(): boolean {
  const kind = pickerProviderKind(process.env);
  return kind !== null && businessFormConfigured(process.env);
}
