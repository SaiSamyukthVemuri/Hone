import type { PilotChoices } from "./us-sms-pilot-copy";

export const TEXT_KINDS = [
  { key: "send_confirmation_sms", label: "Booking confirmations", said: "booking confirmations", ticked: true },
  { key: "send_24h_sms_reminders", label: "24-hour reminders", said: "24-hour reminders", ticked: true },
  { key: "send_2h_sms_reminders", label: "2-hour reminders", said: "2-hour reminders", ticked: false },
] as const;

export type TextKind = (typeof TEXT_KINDS)[number]["key"];
export type TextChoice = Record<TextKind, boolean>;

export function pilotCovers(choices: PilotChoices, key: TextKind | "send_waitlist_invitation_sms"): boolean {
  switch (key) {
    case "send_confirmation_sms": return choices.confirmations;
    case "send_24h_sms_reminders": return choices.reminder_24h;
    case "send_2h_sms_reminders": return choices.reminder_2h;
    default: return false;
  }
}

export const TEXT_CHOICE_SHOWN = "textKindsShown";

const choiceOf = (on: (kind: (typeof TEXT_KINDS)[number]) => boolean) => Object.fromEntries(TEXT_KINDS.map((k) => [k.key, on(k)])) as TextChoice;

export const suggestedTexts = (): TextChoice => choiceOf((k) => k.ticked);

export function parseTextChoice(value: unknown): TextChoice | null {
  if (typeof value !== "object" || value === null) return null;
  const read = value as Record<string, unknown>;
  return TEXT_KINDS.every((k) => typeof read[k.key] === "boolean") ? choiceOf((k) => read[k.key] === true) : null;
}

export function textChoiceFrom(form: FormData): TextChoice | null {
  return form.get(TEXT_CHOICE_SHOWN) === "yes" ? choiceOf((k) => form.get(k.key) === "yes") : null;
}

function enabledKinds(choice: TextChoice | null): string | null {
  const on = TEXT_KINDS.filter((k) => choice?.[k.key]).map((k) => k.said);
  if (on.length === 0) return null;
  const last = on[on.length - 1]!;
  return on.length === 1 ? last : `${on.slice(0, -1).join(", ")} and ${last}`;
}

export function sponsoredTextsNowOn(choices: PilotChoices): string | null {
  const list = enabledKinds(choiceOf((kind) => pilotCovers(choices, kind.key)));
  return list && `Your sponsorship covers ${list}. Only clients who agreed can receive these texts. Check your limits in Text messages.`;
}

export function textsNowOn(choice: TextChoice | null): string {
  const list = enabledKinds(choice);
  if (!list) return "Choose which texts your clients get.";
  return `Now on: ${list}. Clients who agreed to texts get them. You can change this any time.`;
}
