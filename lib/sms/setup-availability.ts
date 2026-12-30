import "server-only";
import { businessFormConfigured } from "./customer-profile";
import { pickerProviderKind, pickerWebhookUrls } from "./sender-picker";
import { ownNumberPilotRequired, studioMaySetUpTexts, type SetupStudio } from "./studio-allowlist";
import { tollFreeFormConfigured } from "./toll-free-verification";

// Constraint: the same checks the setup actions refuse on, so no offered number choice can dead-end.
export function ownNumberSetupOpen(studio: SetupStudio): boolean {
  return ownNumberServiceOpen() && studioMaySetUpTexts(studio);
}

export function ownNumberServiceOpen(): boolean {
  return pickerWebhookUrls(process.env) !== null && tollFreeFormOpen();
}

// Constraint: a country-wide invitation cannot target a single studio.
export const textingReminderCountries = (): Array<"CA" | "US"> =>
  !ownNumberPilotRequired(process.env) && ownNumberServiceOpen() ? ["US"] : [];

export function tollFreeFormOpen(): boolean {
  return pickerProviderKind(process.env) !== null && tollFreeFormConfigured(process.env);
}

export function businessFormOpen(): boolean {
  return pickerProviderKind(process.env) !== null && businessFormConfigured(process.env);
}
