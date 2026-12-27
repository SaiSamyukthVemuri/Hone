import type { Studio } from "@/lib/types/database";

// Constraint: studios created before this keep their switches; later ones wait for the texting release.
const TEXTS_WAIT_FROM = Date.parse("2026-12-23T00:00:00Z");

const TEXT_SWITCHES = ["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders", "send_waitlist_invitation_sms"] as const;
type TextSwitch = (typeof TEXT_SWITCHES)[number];
type StudioTexts = Pick<Studio, "created_at" | TextSwitch>;

export const TEXTS_BEING_PREPARED = "Text messages are being prepared for your studio. They can't be turned on yet.";

function textsWait(studio: Pick<Studio, "created_at">): boolean {
  return !(Date.parse(studio.created_at) < TEXTS_WAIT_FROM);
}

export function showTextsBeingPrepared(studio: StudioTexts): boolean {
  return textsWait(studio) && TEXT_SWITCHES.every((key) => studio[key] !== true);
}

export function mayTurnOnTexts(studio: StudioTexts, next: Partial<Record<TextSwitch, boolean>>): boolean {
  return !textsWait(studio) || TEXT_SWITCHES.every((key) => next[key] !== true || studio[key] === true);
}
