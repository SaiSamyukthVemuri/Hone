import "server-only";
import { businessFormConfigured } from "./customer-profile";
import { pickerProviderKind, pickerWebhookUrls } from "./sender-picker";
import { TEXTS_WAIT_FROM } from "./new-studio-texts";
import { studioMaySetUpTexts, type SetupStudio } from "./studio-allowlist";
import { tollFreeFormConfigured } from "./toll-free-verification";
import { SYNTHETIC_FORM_ENV } from "./twilio-account";

// Security: Synthetic inquiry identifiers must never reach the live compliance embed.
export function verificationEnv(kind: "live" | "fake" | null): Readonly<Record<string, string | undefined>> {
  return kind === "fake" && process.env.KAPPA_OWNER_ACCEPTANCE === "true" ? SYNTHETIC_FORM_ENV : process.env;
}

// Constraint: the same checks the setup actions refuse on, so no offered number choice can dead-end.
export function ownNumberSetupOpen(studio: SetupStudio): boolean {
  return ownNumberServiceOpen() && studioMaySetUpTexts(studio);
}

export function ownNumberServiceOpen(): boolean {
  return pickerWebhookUrls(process.env) !== null && tollFreeFormOpen();
}

// Constraint: a new studio gets its own number, never a request that a person at Hone must answer.
export const sharedNumberRequestsOpen = (studio: SetupStudio): boolean =>
  process.env.HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED === "true" && Date.parse(studio.studioCreatedAt) < TEXTS_WAIT_FROM && studioMaySetUpTexts(studio);

export function tollFreeFormOpen(): boolean {
  const kind = pickerProviderKind(process.env);
  return kind !== null && tollFreeFormConfigured(verificationEnv(kind));
}

export function businessFormOpen(): boolean {
  const kind = pickerProviderKind(process.env);
  return kind !== null && businessFormConfigured(verificationEnv(kind));
}
