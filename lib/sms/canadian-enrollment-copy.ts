import { SMS_TERMS_UPDATED } from "./setup-consent";

// Constraint: a new version is required whenever the recorded agreement changes.
export const CANADIAN_ENROLLMENT = {
  version: "shared_texting_agreement_v2",
  lines: [
    "Hone shares one Canadian number between studios. Each text names your studio.",
    "Your current text and email settings stay the same. You can choose which texts to send in Settings.",
    "Clients must agree to appointment texts themselves. Waitlist texts require a separate personal choice.",
    "A STOP to this number stops texts from every studio using it.",
  ],
  agreement: `By turning on texts you accept the SMS Terms, last updated ${SMS_TERMS_UPDATED}. You only text clients who agreed, and never for marketing.`,
} as const;

// Constraint: the opening offer also starts two reminder settings. Keep its words separate from v2.
export const CANADIAN_OPENING = {
  version: "shared_texting_agreement_v3",
  lines: [
    CANADIAN_ENROLLMENT.lines[0],
    "Turning on texts enables booking confirmations and 24-hour reminders. Your other text and email settings stay the same.",
    CANADIAN_ENROLLMENT.lines[2],
    CANADIAN_ENROLLMENT.lines[3],
  ],
  agreement: CANADIAN_ENROLLMENT.agreement,
} as const;
